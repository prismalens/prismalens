// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Server } from "node:http";
import { connect } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { HttpServerHost } from "../transport/http/server-host.js";

vi.setConfig({ testTimeout: 9_000 }); // slowest test 2727 ms; 3x, rounded up to the second, at least 5 s (#1154)

async function closeWithOpenStream(close: (host: HttpServerHost) => Promise<unknown>) {
	const host = new HttpServerHost();
	const server: Server = host.server;
	server.on("request", (_req, res) => {
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.flushHeaders();
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as { port: number };
	const socket = connect(port, "127.0.0.1");
	await new Promise<void>((resolve) => {
		socket.write("GET /stream HTTP/1.1\r\nHost: localhost\r\n\r\n");
		socket.once("data", () => resolve());
	});
	const closed = close(host).then(() => "closed" as const);
	const timedOut = new Promise<"hung">((resolve) =>
		setTimeout(() => resolve("hung"), 2_000).unref(),
	);
	const outcome = await Promise.race([closed, timedOut]);
	socket.destroy();
	await closed;
	return outcome;
}

describe("shutdown with a browser holding an event stream open (walk f20)", () => {
	// Proving a hang means waiting out closeWithOpenStream's 2 s window.
	it("hangs on the server's own close — the bug", { timeout: 10_000 }, async () => {
		const bare = (host: HttpServerHost) => new Promise((done) => host.server.close(done));
		expect(await closeWithOpenStream(bare)).toBe("hung");
	});

	it("closes promptly through the server's host, which destroys open connections", async () => {
		expect(await closeWithOpenStream((host) => host.close())).toBe("closed");
	});
});
