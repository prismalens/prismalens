// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as fs from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Socket } from "node:net";
import { Global, Injectable, Module } from "@nestjs/common";
import { getConfig } from "../../host/config/index.js";

/** `main.ts` refuses a half-configured TLS before anything is built. */
function newServer(): Server {
	const {
		PRISMALENS_PROTOCOL,
		PRISMALENS_SSL_KEY: key,
		PRISMALENS_SSL_CERT: cert,
	} = getConfig();
	if (PRISMALENS_PROTOCOL !== "https" || !key || !cert) return createServer();
	return createTlsServer({
		key: fs.readFileSync(key),
		cert: fs.readFileSync(cert),
	});
}

/** The process's one HTTP server. It exists before it listens, so boot work can await its address. */
@Injectable()
export class HttpServerHost {
	readonly server = newServer();
	private readonly sockets = new Set<Socket>();

	constructor() {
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
@Module({ providers: [HttpServerHost], exports: [HttpServerHost] })
export class HttpServerModule {}
