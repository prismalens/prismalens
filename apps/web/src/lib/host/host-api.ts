// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { Contract } from "@prismalens/wire";
// Routes and methods only, no schemas: a page bundles just the schemas it validates (#1101 category 12).
import routes from "@prismalens/wire/contract.min.json";
import { LIVE_CURSOR_HEADER, type ReadCursor } from "@/lib/api/read-cursor";
import { afterFirstPaint, takeEarly } from "@/lib/first-paint";
import { hostFetch, type KeyedHost } from "./device-key";

/** The server could not be reached. */
export class ConnectionError extends Error {
	constructor(message: string = "Unable to connect to API server") {
		super(message);
		this.name = "ConnectionError";
	}
}

export interface HostApiOptions extends KeyedHost {
	reads: ReadCursor;
	/** Ends every call in flight when the host is closed. */
	signal?: AbortSignal;
}

/** One host's API client and query options, each bound to that host's address. */
export function createHostApi({ base, key, reads, signal }: HostApiOptions) {
	// Node tests have no page to be relative to.
	const origin =
		typeof window === "undefined" ? "http://localhost" : window.location.origin;
	const url = new URL(base, origin).href;
	const send = (input: RequestInfo | URL, init?: RequestInit) => {
		const own =
			init?.signal ?? (input instanceof Request ? input.signal : null);
		return hostFetch({ base, key }, input, {
			...init,
			...(signal && {
				signal: own ? AbortSignal.any([own, signal]) : signal,
			}),
		});
	};
	const link = new OpenAPILink(routes as unknown as Contract, {
		url,
		headers: () => ({ "Content-Type": "application/json" }),
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			signal?.throwIfAborted();
			try {
				const req = input instanceof Request ? input : null;
				const to = new URL(req ? req.url : String(input), url);
				const at = to.pathname + to.search;
				// The HTML may have started this call already; else the first paint may go first.
				const early =
					(init?.method ?? req?.method ?? "GET") === "GET"
						? takeEarly(at)
						: null;
				const read = () => afterFirstPaint(at, () => send(input, init));
				let response = await (early ?? read());
				// The HTML's answer predates the change stream this page joined since: ask again.
				// It carries no device key either, so a route that takes one refused it.
				if (
					early &&
					(response.status === 403 ||
						reads.beforeJoin(response.headers.get(LIVE_CURSOR_HEADER), true))
				)
					response = await read();
				signal?.throwIfAborted();
				reads.noteReadCursor(response.headers.get(LIVE_CURSOR_HEADER));
				if (
					response.status === 502 ||
					response.status === 503 ||
					response.status === 504
				)
					throw new ConnectionError("API server is unavailable");
				return response;
			} catch (error) {
				// A network failure is fetch's TypeError.
				if (error instanceof TypeError) throw new ConnectionError();
				throw error;
			}
		},
	});
	const client: ContractRouterClient<Contract> = createORPCClient(link);
	return { client, orpc: createTanstackQueryUtils(client) };
}

export type HostApi = ReturnType<typeof createHostApi>;
