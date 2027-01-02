#!/usr/bin/env npx tsx
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Load on the event write path: WORKING threads of THREADS write agent events at once, while one
// reader pages a working thread's events in a loop. Prints events per second, how many commits
// SQLite made, how long a transaction held the writing connection and how long reads waited.
//   pnpm --filter prismalens exec tsx scripts/store-load.ts [--threads 1000] [--working 200] [--batches 20] [--batch 10]
// By default each thread sends BATCHES batches of BATCH events, one after the other. With --stream it
// sends the same events one at a time through a run's own batcher, as an agent's output arrives:
// --rate is events per second per thread, 0 for as fast as the loop turns.
// It makes a home of its own under the OS temp folder and removes it.
// STORE_LOAD_SQL=1 also prints each statement: how often it ran, for how long, and how long it waited.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import type { CanonicalEvent } from "@prismalens/wire";

const { values } = parseArgs({
	options: {
		threads: { type: "string", default: "1000" },
		working: { type: "string", default: "200" },
		batches: { type: "string", default: "20" },
		batch: { type: "string", default: "10" },
		stream: { type: "boolean", default: false },
		rate: { type: "string", default: "0" },
	},
});
const THREADS = Number(values.threads);
const WORKING = Number(values.working);
const BATCHES = Number(values.batches);
const BATCH = Number(values.batch);
const RATE = Number(values.rate);
if (WORKING > THREADS)
	throw new Error(`--working ${WORKING} is more than --threads ${THREADS}`);

const home = mkdtempSync(join(tmpdir(), "pl-store-load-"));
process.env.PRISMALENS_HOME = home;
process.env.LOG_LEVEL ??= "error";

/** Closes the database once it is open, so the home can be removed. */
let close = async () => {};
try {
	const { observeSqliteCalls } = await import("../src/store/index.js");
	const { resolveMigrationsDir, runMigrations } = await import(
		"../src/store/migrator/index.js"
	);
	const { PrismaService } = await import(
		"../src/store/prisma/prisma.service.js"
	);
	const { ThreadRunsService } = await import(
		"../src/threads/runs/thread-runs.service.js"
	);
	const { createPrismaThreadStore } = await import(
		"../src/threads/dispatch/prisma-thread-store.js"
	);

	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	const prisma = new PrismaService();
	close = () => prisma.$disconnect();
	await prisma.$connect();
	const runs = new ThreadRunsService(prisma, {
		isResetting: () => false,
		resetGeneration: () => 0,
		resetSince: () => false,
	} as never);

	const ids = Array.from({ length: THREADS }, () => randomUUID());
	await prisma.thread.createMany({
		data: ids.map((id, i) => ({
			id,
			status: i < WORKING ? "running" : "completed",
			harness: "opencode",
		})),
	});
	const working = ids.slice(0, WORKING);

	const step = (id: string, seq: number): CanonicalEvent => ({
		kind: "agent_step",
		runId: id,
		branchId: "main",
		path: [],
		seq,
		ts: new Date().toISOString(),
		text: `step ${seq} of a turn, with a sentence of output as an agent writes one`,
		toolCalls: [],
	});

	// One transaction at a time: a write that settles outside one committed on its own.
	let commits = 0;
	let inTransaction = false;
	const isWrite = (sql: string | undefined) =>
		/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql ?? "");
	let sqliteMs = 0;
	const holds: number[] = [];
	const byKind = new Map<string, number>();
	const bySql = new Map<string, { n: number; ran: number; waited: number }>();
	const unobserve = observeSqliteCalls((kind, waited, _ahead, detail) => {
		sqliteMs += detail.ranMs ?? 0;
		byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
		if (process.env.STORE_LOAD_SQL) {
			const k = `${kind} ${(detail.sql ?? "").slice(0, 60)}`;
			const was = bySql.get(k) ?? { n: 0, ran: 0, waited: 0 };
			bySql.set(k, {
				n: was.n + 1,
				ran: was.ran + (detail.ranMs ?? 0),
				waited: was.waited + waited,
			});
		}
		if (kind === "startTransaction") inTransaction = true;
		else if (kind === "commit" || kind === "rollback") {
			inTransaction = false;
			if (kind === "commit") commits++;
			if (detail.heldMs !== undefined) holds.push(detail.heldMs);
		} else if (!inTransaction && isWrite(detail.sql)) commits++;
	});

	let writing = true;
	const reads: number[] = [];
	const reader = (async () => {
		for (let i = 0; writing; i++) {
			const started = performance.now();
			await runs.getEvents(working[i % WORKING] as string, undefined, 50);
			reads.push(performance.now() - started);
			await new Promise((done) => setTimeout(done, 2));
		}
	})();

	const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
	let batches = 0;
	const send = (id: string, events: CanonicalEvent[]) => {
		batches++;
		return runs.appendEvents(id, events);
	};
	const started = performance.now();
	await Promise.all(
		working.map(async (id, n) => {
			if (!values.stream) {
				for (let b = 0; b < BATCHES; b++)
					await send(
						id,
						Array.from({ length: BATCH }, (_, i) => step(id, b * BATCH + i)),
					);
				return;
			}
			const store = createPrismaThreadStore(
				{ appendEvents: send, recordLostEvents: async () => {} } as never,
				{ threadId: id, runId: id, resume: { note: "" } },
			);
			// Threads start spread over one interval, as agents do not write in step.
			if (RATE) await sleep((1000 / RATE) * (n / WORKING));
			for (let i = 0; i < BATCHES * BATCH; i++) {
				await store.append(step(id, i));
				await (RATE ? sleep(1000 / RATE) : new Promise(setImmediate));
			}
			await store.flush();
		}),
	);
	const seconds = (performance.now() - started) / 1000;
	writing = false;
	await reader;
	unobserve();

	const events = WORKING * BATCHES * BATCH;
	const stored = await prisma.threadEvent.count();
	const spread = (times: number[]) => {
		times.sort((a, b) => a - b);
		const at = (q: number) =>
			(
				times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0
			).toFixed(1);
		return { p50: at(0.5), p99: at(0.99), worst: at(1) };
	};
	console.log(
		JSON.stringify(
			{
				threads: THREADS,
				working: WORKING,
				events,
				stored,
				seconds: Number(seconds.toFixed(2)),
				eventsPerSecond: Math.round(events / seconds),
				batches,
				eventsPerBatch: Number((events / batches).toFixed(1)),
				commits,
				writerHeldMs: spread(holds),
				sqliteSeconds: Number((sqliteMs / 1000).toFixed(2)),
				calls: Object.fromEntries(byKind),
				reads: reads.length,
				readWaitMs: spread(reads),
			},
			null,
			2,
		),
	);

	if (process.env.STORE_LOAD_SQL)
		console.table(
			Object.fromEntries(
				[...bySql].map(([k, v]) => [
					k,
					{
						n: v.n,
						ranMs: Math.round(v.ran),
						perMs: (v.ran / v.n).toFixed(3),
						waitedMs: Math.round(v.waited),
					},
				]),
			),
		);
} finally {
	// Also when the run threw: a failed run leaves no database behind.
	await close();
	rmSync(home, {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 200,
	});
}
