// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import type { NextFunction, Request, Response } from "express";
import * as clock from "../../host/clock.js";
import { observeSqliteCalls } from "../../store/index.js";

/** A request slower than this is logged with where its time went. */
export const SLOW_REQUEST_MS = 2_000;
const TICK_MS = 50;
/** Lag under this is timer jitter, not a blocked loop. */
const LAG_FLOOR_MS = 20;
const MAX_STALLS = 2_000;

interface Stall {
	/** When the late tick ran: the loop was held from `at - lag` to `at`. */
	at: number;
	lag: number;
}

interface RequestTime {
	/** `METHOD /path`, naming the request a slow SQLite call ran for. */
	label: string;
	dbCalls: number;
	dbMs: number;
	dbLongest: number;
	dbAhead: number;
}

export interface SlowRequest {
	method: string;
	path: string;
	ms: number;
	/** The longest event-loop block that overlapped the request. */
	loopHeldMs: number;
	dbCalls: number;
	dbMs: number;
	dbLongest: number;
	/** The most worker calls already queued when one of this request's calls was made. */
	dbAhead: number;
}

const current = new AsyncLocalStorage<RequestTime>();

let counting = false;
/** One observer for every middleware: each round trip counts once, against the request it ran for. */
function countRequestSql(): void {
	if (counting) return;
	counting = true;
	observeSqliteCalls((_kind, waitedMs, ahead) => {
		const time = current.getStore();
		if (!time) return;
		time.dbCalls++;
		time.dbMs += waitedMs;
		time.dbLongest = Math.max(time.dbLongest, waitedMs);
		time.dbAhead = Math.max(time.dbAhead, ahead);
	});
}

/** A SQLite statement slower than this, or a transaction holding the connection longer, is logged. */
export const SLOW_SQL_MS = 250;

/**
 * Reports a statement that ran slowly, or a transaction that held the one runtime connection
 * long enough to queue every other database call behind it, with the request it ran for.
 */
export function reportSlowSql(
	report: (line: string) => void,
	thresholdMs = SLOW_SQL_MS,
): () => void {
	const ms = (n: number) => `${Math.round(n)}ms`;
	const head = (sql: string | undefined) =>
		(sql ?? "").replace(/\s+/g, " ").slice(0, 160);
	return observeSqliteCalls((kind, waitedMs, ahead, d) => {
		const by = current.getStore()?.label ?? "background work";
		if (d.heldMs !== undefined && d.heldMs >= thresholdMs)
			report(
				`Slow SQLite transaction: held the connection ${ms(d.heldMs)} over ${d.statements ?? 0} statements (${kind}), for ${by}: ${head(d.firstSql)}`,
			);
		else if (d.ranMs !== undefined && d.ranMs >= thresholdMs)
			report(
				`Slow SQLite statement: ran ${ms(d.ranMs)} after waiting ${ms(waitedMs - d.ranMs)} behind ${ahead} calls, for ${by}: ${head(d.sql)}`,
			);
	});
}

export function formatSlowRequest(r: SlowRequest): string {
	const ms = (n: number) => `${Math.round(n)}ms`;
	return `Slow request: ${r.method} ${r.path} took ${ms(r.ms)}; event loop held up to ${ms(r.loopHeldMs)}; database ${r.dbCalls} calls waited ${ms(r.dbMs)} (longest ${ms(r.dbLongest)}, up to ${r.dbAhead} queued ahead)`;
}

/**
 * Wires both slow reports to `log.debug`: they are diagnostics, so a default-level log leaves
 * them out, and `PRISMALENS_LOG_LEVEL=debug` turns them on (#1444).
 */
export function createSlowDiagnostics(
	log: { debug(message: string): void },
	options: { requestMs?: number; sqlMs?: number } = {},
) {
	reportSlowSql((line) => log.debug(line), options.sqlMs);
	return createSlowRequestMiddleware(
		(slow) => log.debug(formatSlowRequest(slow)),
		{ thresholdMs: options.requestMs },
	);
}

/**
 * Times each API request and reports one slower than {@link SLOW_REQUEST_MS}, splitting the
 * wait between a blocked event loop and the SQLite worker queue (#1376). Streams are skipped.
 */
export function createSlowRequestMiddleware(
	report: (slow: SlowRequest) => void,
	options: { thresholdMs?: number; now?: () => number } = {},
) {
	const threshold = options.thresholdMs ?? SLOW_REQUEST_MS;
	const now = options.now ?? (() => performance.now());
	const stalls: Stall[] = [];
	let expected = now() + TICK_MS;
	clock
		.setInterval(() => {
			const at = now();
			const lag = at - expected;
			expected = at + TICK_MS;
			if (lag < LAG_FLOOR_MS) return;
			stalls.push({ at, lag });
			if (stalls.length > MAX_STALLS) stalls.shift();
		}, TICK_MS)
		.unref();
	countRequestSql();
	return (req: Request, res: Response, next: NextFunction) => {
		const start = now();
		const time: RequestTime = {
			label: `${req.method} ${req.originalUrl.split("?")[0] ?? req.originalUrl}`,
			dbCalls: 0,
			dbMs: 0,
			dbLongest: 0,
			dbAhead: 0,
		};
		res.once("close", () => {
			const end = now();
			if (end - start < threshold) return;
			if (
				String(res.getHeader("Content-Type") ?? "").includes(
					"text/event-stream",
				)
			)
				return;
			// A block still running at close has no late tick yet; how overdue the next tick is counts.
			const overdue = end - expected;
			let loopHeldMs = overdue >= LAG_FLOOR_MS ? overdue : 0;
			for (const s of stalls)
				if (s.at > start && s.at - s.lag < end)
					loopHeldMs = Math.max(loopHeldMs, s.lag);
			report({
				method: req.method,
				path: req.originalUrl.split("?")[0] ?? req.originalUrl,
				ms: end - start,
				loopHeldMs,
				...time,
			});
		});
		current.run(time, next);
	};
}
