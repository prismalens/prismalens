// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { StandardOpenAPICodec } from "@orpc/openapi/standard";
/**
 * One contract procedure answered by oRPC's OpenAPI handler. Express matches the path, as it takes
 * any letter case and a trailing slash, which oRPC's own matcher does not.
 */
import {
	StandardBracketNotationSerializer,
	StandardOpenAPIJsonSerializer,
	StandardOpenAPISerializer,
	standardizeHTTPPath,
} from "@orpc/openapi-client/standard";
import { type AnyProcedure, ORPCError, onError } from "@orpc/server";
import { experimental_RethrowHandlerPlugin as RethrowHandlerPlugin } from "@orpc/server/plugins";
import {
	StandardHandler,
	type StandardHandlerOptions,
} from "@orpc/server/standard";
import {
	sendStandardResponse,
	toStandardLazyRequest,
} from "@orpc/standard-server-node";
import type { RequestHandler } from "express";
import type { HttpContext } from "../../shared/utils/implement.js";
import { logOrpcError } from "../../shared/utils/orpc-errors.js";

const codec = new StandardOpenAPICodec(
	new StandardOpenAPISerializer(
		new StandardOpenAPIJsonSerializer({}),
		new StandardBracketNotationSerializer({}),
	),
	{},
);

/** A contract's `/a/{id}/{+rest}` as Express writes it. */
export const toExpressPath = (path: `/${string}`): string =>
	standardizeHTTPPath(path)
		.replace(/\/\{\+([^}]+)\}/g, "/*$1")
		.replace(/\/\{([^}]+)\}/g, "/:$1");

type Matched = ReturnType<typeof toStandardLazyRequest> & {
	params: Record<string, string>;
};

export function serveProcedure(
	procedure: AnyProcedure,
	observe: NonNullable<
		StandardHandlerOptions<HttpContext>["clientInterceptors"]
	> = [],
): RequestHandler {
	const handler = new StandardHandler<HttpContext>(
		procedure,
		// Express has already matched; its params ride on the request, which only `decode` reads.
		{ init: () => {}, match: () => Promise.resolve({ path: [], procedure }) },
		{
			decode: (request, _, matched) =>
				codec.decode(request, (request as Matched).params, matched),
			encode: (output, matched) => codec.encode(output, matched),
			encodeError: (error) => codec.encodeError(error),
		},
		{
			clientInterceptors: [...observe, onError(logOrpcError)],
			// What is not an ORPCError is answered by `errors.ts`.
			plugins: [
				new RethrowHandlerPlugin({
					filter: (error) => !(error instanceof ORPCError),
				}),
			],
		},
	);
	return async (req, res) => {
		const params = Object.fromEntries(
			Object.entries(req.params ?? {}).map(([name, value]) => [
				name,
				Array.isArray(value) ? value.join("/") : value,
			]),
		);
		const request: Matched = Object.assign(toStandardLazyRequest(req, res), {
			params,
		});
		const result = await handler.handle(request, { context: { request: req } });
		if (result.matched) await sendStandardResponse(res, result.response, {});
	};
}
