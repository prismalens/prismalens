// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createServer,
	request as httpRequest,
	type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { observeSqliteCalls, prisma } from "../../store/index.js";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as clock from "../../host/clock.js";
import {
	createSlowDiagnostics,
	createSlowRequestMiddleware,
	formatSlowRequest,
	reportSlowSql,
	type SlowRequest,
} from "./slow-request.middleware.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test ~0.5 s; 3x, rounded up to the second, at least 5 s (#1154)

let server: Server | undefined;
let reported: SlowRequest[];
let sqlLines: string[];
let stopSql: (() => void) | undefined;

function busyWait(ms: number): void {
	const start = performance.now();
	while (performance.now() - start < ms) {}
}

async function serve(
	handler: RequestHandler,
	diagnostics = createSlowRequestMiddleware((s) => reported.push(s), {
		thresholdMs: 100,
	}),
): Promise<number> {
	const app = express();
	app.use("/api", diagnostics);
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
	sqlLines = [];
	stopSql = undefined;
});

afterEach(async () => {
	stopSql?.();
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
		expect(await get(port, "/api/stream")).toBe("data: hello\n\n");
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
		expect(slow?.dbLongest).toBe(slow?.dbMs);
		expect(slow?.dbAhead).toBe(0);
	});
});

/** A transaction that holds the connection for ~300 ms between its two statements. */
const heldTransaction = () =>
	prisma.$transaction(async (tx) => {
		await tx.$queryRawUnsafe("SELECT   1 AS\n first");
		await clock.sleep(300);
		await tx.$queryRawUnsafe("SELECT 2 AS second");
	});

const COUNT_TO_A_MILLION =
	"WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 1000000) SELECT count(*) AS total FROM c";

/** Records each statement's own run time as the worker reports it, keyed by its SQL. */
function recordRanMs(): { ran: Map<string, number>; stop: () => void } {
	const ran = new Map<string, number>();
	const stop = observeSqliteCalls((_kind, _waited, _ahead, d) => {
		if (d.sql !== undefined && d.ranMs !== undefined) ran.set(d.sql, d.ranMs);
	});
	return { ran, stop };
}

describe("reportSlowSql", () => {
	it("reports a transaction held 300 ms inside a request once, naming the request without its query string and the first statement", async () => {
		stopSql = reportSlowSql((l) => sqlLines.push(l), 100);
		const port = await serve(async (_req, res) => {
			await heldTransaction();
			res.json({ ok: true });
		});
		await get(port, "/api/x?y=1");
		await settle();

		expect(sqlLines).toHaveLength(1);
		expect(sqlLines[0]).toMatch(
			/^Slow SQLite transaction: held the connection 3\d\dms over 3 statements \(commit\), for GET \/api\/x: SELECT 1 AS first$/,
		);
	});

	it("says background work for a transaction held outside any request", async () => {
		stopSql = reportSlowSql((l) => sqlLines.push(l), 100);
		await heldTransaction();

		expect(sqlLines).toHaveLength(1);
		expect(sqlLines[0]).toMatch(
			/^Slow SQLite transaction: held the connection 3\d\dms over 3 statements \(commit\), for background work: SELECT 1 AS first$/,
		);
	});

	it("reports nothing for fast work", async () => {
		stopSql = reportSlowSql((l) => sqlLines.push(l), 100);
		await prisma.$transaction(async (tx) => {
			await tx.$queryRawUnsafe("SELECT 1");
		});
		await prisma.$queryRaw`SELECT 1`;

		expect(sqlLines).toEqual([]);
	});

	it("stops reporting once unsubscribed", async () => {
		const stop = reportSlowSql((l) => sqlLines.push(l), 100);
		stop();
		await heldTransaction();

		expect(sqlLines).toEqual([]);
	});

	it("reports a statement that ran past the threshold, with how long it ran and the request", async () => {
		const observed = recordRanMs();
		stopSql = reportSlowSql((l) => sqlLines.push(l), 0);
		const port = await serve(async (_req, res) => {
			await prisma.$queryRawUnsafe(COUNT_TO_A_MILLION);
			res.json({ ok: true });
		});
		await get(port, "/api/slow-statement?z=1");
		await settle();

		const requestLines = sqlLines.filter((line) =>
			line.includes("for GET /api/slow-statement:"),
		);
		expect(requestLines).toHaveLength(1);
		const match = requestLines[0]?.match(
			/^Slow SQLite statement: ran (\d+)ms after waiting \d+ms behind 0 calls, for GET \/api\/slow-statement: WITH RECURSIVE c\(n\) AS \(SELECT 1 UNION ALL SELECT n \+ 1 FROM c WHERE n < 1000000\) SELECT count\(\*\) AS total FROM c$/,
		);
		observed.stop();
		expect(Number(match?.[1])).toBe(Math.round(observed.ran.get(COUNT_TO_A_MILLION) ?? Number.NaN));
	});

	it("preserves a request statement's error and reports its SQL and run time once when it exceeds the threshold", async () => {
		const observed = recordRanMs();
		stopSql = reportSlowSql((l) => sqlLines.push(l), 0);
		const sql =
			"WITH RECURSIVE c(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM c WHERE n < 3000000) " +
			"SELECT sum(CASE WHEN n = 3000000 THEN 9223372036854775807 ELSE n END) FROM c";
		let rejection: unknown;
		const router = express.Router();
		router.get("/slow-failed-statement", async (_req, res) => {
			await prisma.$queryRawUnsafe(sql);
			res.sendStatus(200);
		});
		const onError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
			rejection = error;
			res.sendStatus(500);
		};
		router.use(onError);
		const port = await serve(router);

		expect(await get(port, "/api/slow-failed-statement")).toBe(
			"Internal Server Error",
		);
		expect(rejection).toMatchObject({
			code: "P2010",
			meta: {
				driverAdapterError: { cause: { originalMessage: "integer overflow" } },
			},
		});

		const requestLines = sqlLines.filter((line) =>
			line.includes("for GET /api/slow-failed-statement:"),
		);
		expect(requestLines).toHaveLength(1);
		const match = requestLines[0]?.match(
			/^Slow SQLite statement: ran (\d+)ms after waiting \d+ms behind 0 calls, for GET \/api\/slow-failed-statement: (.+)$/,
		);
		observed.stop();
		expect(Number(match?.[1])).toBe(Math.round(observed.ran.get(sql) ?? Number.NaN));
		expect(match?.[2]).toBe(sql);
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

it("logs the slow SQLite statement and slow request at debug only", async () => {
	const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
	const diagnostics = createSlowDiagnostics(log, { requestMs: 0, sqlMs: 0 });
	const port = await serve(
		async (_req, res) => {
			await prisma.$queryRawUnsafe(
				"WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 1000000) SELECT count(*) AS total FROM c",
			);
			res.json({ ok: true });
		},
		diagnostics,
	);
	await get(port, "/api/diagnostics?query=1");
	await settle();

	expect(
		log.debug.mock.calls.filter(([line]) => line.includes("GET /api/diagnostics")),
	).toEqual([
		[
			expect.stringMatching(
				/^Slow SQLite statement: ran \d+ms after waiting \d+ms behind 0 calls, for GET \/api\/diagnostics: WITH RECURSIVE c\(n\) AS \(SELECT 1 UNION ALL SELECT n \+ 1 FROM c WHERE n < 1000000\) SELECT count\(\*\) AS total FROM c$/,
			),
		],
		[
			expect.stringMatching(
				/^Slow request: GET \/api\/diagnostics took \d+ms; event loop held up to \d+ms; database 1 calls waited (\d+)ms \(longest \1ms, up to 0 queued ahead\)$/,
			),
		],
	]);
	expect(log.info).not.toHaveBeenCalled();
	expect(log.warn).not.toHaveBeenCalled();
});

afterAll(async () => {
	await prisma.$disconnect();
});

