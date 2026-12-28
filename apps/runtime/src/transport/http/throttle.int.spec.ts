// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type ErrorRequestHandler } from "express";
import { expect, it, vi } from "vitest";
import { threadStreams, throttle } from "./throttle.js";

vi.setConfig({ testTimeout: 5_000 });

it("limits reconnects to one thread without exhausting another thread's stream quota", async () => {
	const app = express();
	app.get("/threads/:id/stream", ...throttle(threadStreams, [{ name: "medium", ttl: 60_000, limit: 1 }]), (_req, res) => {
		res.end();
	});
	const refused: ErrorRequestHandler = (error, _req, res, _next) => {
		res.status(error.status).end();
	};
	app.use(refused);
	const server = app.listen(0, "127.0.0.1");
	try {
		await once(server, "listening");
		const { port } = server.address() as AddressInfo;
		const connect = async (id: string) => (await fetch(`http://127.0.0.1:${port}/threads/${id}/stream`)).status;
		expect([await connect("one"), await connect("one"), await connect("two")]).toEqual([200, 429, 200]);
	} finally {
		server.closeAllConnections();
		server.close();
	}
});
