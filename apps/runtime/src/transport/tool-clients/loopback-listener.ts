// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type RequestListener, type Server } from "node:http";

const V4 = "127.0.0.1";
const V6 = "::1";
/** This computer has no IPv6 loopback. */
const NO_V6 = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);
/** Someone else holds the port, or Windows keeps it back. */
const HELD = new Set(["EADDRINUSE", "EACCES"]);

export interface LoopbackListener {
	port: number;
	close(): Promise<void>;
}

function listen(
	port: number,
	host: string,
	handler: RequestListener,
): Promise<Server> {
	const server = createServer(
		{ headersTimeout: 10_000, requestTimeout: 30_000 },
		handler,
	);
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen({ port, host, exclusive: true }, () => {
			server.off("error", reject);
			resolve(server);
		});
	});
}

function close(server: Server): Promise<void> {
	return new Promise((resolve) => {
		server.close(() => resolve());
		server.closeAllConnections();
	});
}

const codeOf = (error: unknown): string =>
	(error as NodeJS.ErrnoException)?.code ?? "";

/** Opens `port` on both loopback addresses, or on neither. Null: it is held on one of them. */
export async function listenOnLoopback(
	port: number,
	handler: RequestListener,
): Promise<LoopbackListener | null> {
	const open: Server[] = [];
	try {
		open.push(await listen(port, V4, handler));
		try {
			open.push(await listen(port, V6, handler));
		} catch (error) {
			if (!NO_V6.has(codeOf(error))) throw error;
		}
	} catch (error) {
		await Promise.all(open.map(close));
		if (HELD.has(codeOf(error))) return null;
		throw error;
	}
	return {
		port,
		close: async () => {
			await Promise.all(open.map(close));
		},
	};
}
