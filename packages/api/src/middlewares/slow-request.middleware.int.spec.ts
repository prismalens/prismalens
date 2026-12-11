// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createServer,
	request as httpRequest,
	type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "@prismalens/database";
import express, { type RequestHandler } from "express";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as clock from "../core/clock.js";
import {
	createSlowRequestMiddleware,
	formatSlowRequest,
	type SlowRequest,
} from "./slow-request.middleware.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test ~0.5 s; 3x, rounded up to the second, at least 5 s (#1154)

let server: Server | undefined;
let reported: SlowRequest[];

function busyWait(ms: number): void {
	const until = clock.now() + ms;
	while (clock.now() < until) {}
}

async function serve(handler: RequestHandler): Promise<number> {
	const app = express();
	app.use("/api", createSlowRequestMiddleware((s) => reported.push(s), {
		thresholdMs: 100,
	}));
	app.use("/api", handler);
	server = createServer(app);
	await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
	return (server.address() as AddressInfo).port;
}

function get(port: number, path: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const req = httpRequest(
			{ host: "127.0.0.1", port, path, agent: false },
			(res) => {
				let body = "";
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () => resolve(body));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

/** The middleware reports on the response's close event, which can land just after the client sees the end. */
async function settle(): Promise<void> {
	await clock.sleep(50);
}

beforeEach(async () => {
	await prisma.$connect();
	reported = [];
});

afterEach(async () => {
	await new Promise<void>((resolve) =>
		server ? server.close(() => resolve()) : resolve(),
	);
	server = undefined;
});

describe("slow-request middleware", () => {
	it("reports a request that blocks the loop with its method, its path without the query, its duration and the block it held", async () => {
		const port = await serve(async (_req, res) => {
			busyWait(300);
			// One turn of the loop for the late sampler tick before the response closes; answering in the same turn reports 0.
			await clock.sleep(60);
			res.json({ ok: true });
		});
		await get(port, "/api/threads/list?page=2&q=x");
		await settle();

		expect(reported).toHaveLength(1);
		const [slow] = reported;
		expect(slow?.method).toBe("GET");
		expect(slow?.path).toBe("/api/threads/list");
		expect(slow?.ms).toBeGreaterThanOrEqual(300);
		// Lower bound only: the sampler sees the block as one late tick, whose lag is at most the block.
		expect(slow?.loopHeldMs).toBeGreaterThanOrEqual(250);
		expect(slow).toMatchObject({
			dbCalls: 0,
			dbMs: 0,
			dbLongest: 0,
			dbAhead: 0,
		});
	});

	it("reports the block of a request that busy-waits and answers in the same turn, before any late sampler tick has run", async () => {
		const port = await serve((_req, res) => {
			busyWait(300);
			res.json({ ok: true });
		});
		await get(port, "/api/same-turn");
		await settle();

		expect(reported).toHaveLength(1);
		expect(reported[0]?.ms).toBeGreaterThanOrEqual(300);
		// Lower bound only: the next tick was due at most one 50 ms interval after the request began, so it is overdue by at least 250 ms.
		expect(reported[0]?.loopHeldMs).toBeGreaterThanOrEqual(250);
	});

	it("does not report a request faster than the threshold", async () => {
		const port = await serve((_req, res) => {
			res.json({ ok: true });
		});
		await get(port, "/api/fast");
		await settle();

		expect(reported).toEqual([]);
	});

	it("does not report a slow event-stream response", async () => {
		const port = await serve(async (_req, res) => {
			res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
			res.write("data: hello\n\n");
			await clock.sleep(200);
			res.end();
		});
		expect(await get(port, "/api/events")).toBe("data: hello\n\n");
		await settle();

		expect(reported).toEqual([]);
	});

	it("counts the SQLite worker round trips a slow request made, and the time it waited on them", async () => {
		const port = await serve(async (_req, res) => {
			await prisma.$queryRaw`SELECT 1`;
			await clock.sleep(150);
			res.json({ ok: true });
		});
		await get(port, "/api/db");
		await settle();

		expect(reported).toHaveLength(1);
		const [slow] = reported;
		expect(slow?.dbCalls).toBe(1);
		expect(slow?.dbMs).toBeGreaterThan(0);
		expect(slow?.dbLongest).toBeGreaterThan(0);
		expect(slow?.dbLongest).toBeLessThanOrEqual(slow?.dbMs ?? 0);
		expect(slow?.dbAhead).toBe(0);
	});
});

describe("formatSlowRequest", () => {
	it("renders the request, the block and the database wait with rounded milliseconds", () => {
		expect(
			formatSlowRequest({
				method: "POST",
				path: "/api/rpc/threads",
				ms: 2345.6,
				loopHeldMs: 1200.4,
				dbCalls: 7,
				dbMs: 640.5,
				dbLongest: 310.49,
				dbAhead: 3,
			}),
		).toBe(
			"Slow request: POST /api/rpc/threads took 2346ms; event loop held up to 1200ms; database 7 calls waited 641ms (longest 310ms, up to 3 queued ahead)",
		);
	});
});

afterAll(async () => {
	await prisma.$disconnect();
});

