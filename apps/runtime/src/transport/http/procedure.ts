// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One contract procedure answered by oRPC's OpenAPI handler. Express matches the path, as it takes
 * any letter case and a trailing slash, which oRPC's own matcher does not.
 */
import { standardizeHTTPPath, StandardBracketNotationSerializer, StandardOpenAPIJsonSerializer, StandardOpenAPISerializer } from "@orpc/openapi-client/standard";
import { StandardOpenAPICodec } from "@orpc/openapi/standard";
import { type AnyProcedure, ORPCError, onError } from "@orpc/server";
import { experimental_RethrowHandlerPlugin as RethrowHandlerPlugin } from "@orpc/server/plugins";
import { StandardHandler, type StandardHandlerOptions } from "@orpc/server/standard";
import { sendStandardResponse, toStandardLazyRequest } from "@orpc/standard-server-node";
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

export function serveProcedure(
	procedure: AnyProcedure,
	observe: NonNullable<StandardHandlerOptions<HttpContext>["clientInterceptors"]> = [],
): RequestHandler {
	return async (req, res) => {
		const params = Object.fromEntries(
			Object.entries(req.params ?? {}).map(([name, value]) => [
				name,
				Array.isArray(value) ? value.join("/") : value,
			]),
		);
		const handler = new StandardHandler<HttpContext>(
			procedure,
			{
				init: () => {},
				match: () => Promise.resolve({ path: [], procedure, params }),
			},
			codec,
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
		const result = await handler.handle(toStandardLazyRequest(req, res), {
			context: { request: req },
		});
		if (result.matched) await sendStandardResponse(res, result.response, {});
	};
}
