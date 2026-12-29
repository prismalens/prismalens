// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Socket } from "node:net";
import { Global, Module } from "@nestjs/common";
import { getConfig } from "../../host/config/index.js";

/** `main.ts` refuses a half-configured TLS before anything is built. */
async function newServer(): Promise<Server> {
	const {
		PRISMALENS_PROTOCOL,
		PRISMALENS_SSL_KEY: key,
		PRISMALENS_SSL_CERT: cert,
	} = getConfig();
	if (PRISMALENS_PROTOCOL !== "https" || !key || !cert) return createServer();
	return createTlsServer({
		key: await readFile(key),
		cert: await readFile(cert),
	});
}

/** The handler ahead of every route. Its module provides it, so the HTTP layer imports no feature. */
export const FIRST_PAGE = Symbol("FIRST_PAGE");

/** The process's one HTTP server. It exists before it listens, so boot work can await its address. */
export class HttpServerHost {
	private readonly sockets = new Set<Socket>();

	constructor(readonly server: Server = createServer()) {
		this.server.on("connection", (socket) => {
			this.sockets.add(socket);
			socket.once("close", () => this.sockets.delete(socket));
		});
	}

	/** An open event stream or socket would otherwise keep the close waiting forever. */
	close(): Promise<void> {
		if (!this.server.listening) return Promise.resolve();
		const closed = new Promise<void>((done) => this.server.close(() => done()));
		for (const socket of this.sockets) socket.destroy();
		return closed;
	}
}

@Global()
@Module({
	providers: [
		{
			provide: HttpServerHost,
			useFactory: async () => new HttpServerHost(await newServer()),
		},
	],
	exports: [HttpServerHost],
})
export class HttpServerModule {}
