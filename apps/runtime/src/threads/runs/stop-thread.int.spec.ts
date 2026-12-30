// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startService, stopService } from "../../../test/support/running.js";
import { getConfig } from "../../host/config/index.js";
import { observeSqliteCalls } from "../../store/index.js";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { DispatchService } from "../dispatch/dispatch.service.js";
import { ThreadQueue } from "../queue/thread-queue.js";
import { stopThread } from "./stop-thread.js";
import { ThreadRunsService } from "./thread-runs.service.js";

vi.setConfig({ testTimeout: 15_000 });

// The production worker, with a preload that can fail a statement of its connection.
vi.mock(import("node:worker_threads"), async (original) => {
	const actual = await original();
	const faults = new URL("../../store/__fixtures__/sqlite-faults.mjs", import.meta.url);
	class Worker extends actual.Worker {
		constructor(file: string | URL, options?: ConstructorParameters<typeof actual.Worker>[1]) {
			super(file, { ...options, execArgv: ["--import", faults.href] });
		}
	}
	return { ...actual, Worker };
});

const prisma = new PrismaService();
const resets = {
	isResetting: () => false,
	resetGeneration: () => 0,
	resetSince: () => false,
} as never;
const runs = new ThreadRunsService(prisma, resets);
const db = getConfig().PRISMALENS_DB_URL.replace(/^file:/, "");
const faults = join(dirname(db), "faults");
/** An independent connection: only committed rows are visible to it. */
let outside: Database.Database;

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
	outside = new Database(db, { readonly: true });
});
afterAll(async () => {
	outside.close();
	await prisma.$disconnect();
});

/** A running thread, and the real dispatch service holding its run; `told` counts the cancels that reach it. */
async function running() {
	const { id } = await prisma.thread.create({ data: { status: "running", harness: "opencode" } });
	const root = randomUUID();
	await prisma.job.create({
		data: {
			threadId: id,
			status: "running",
			claimedAt: new Date(),
			root,
			payload: JSON.stringify({ threadId: id, turn: { id: root, retries: 0 } }),
		},
	});
	const none = undefined;
	const dispatch = new DispatchService(
		{ publish: () => 0, subscribe: () => ({ unsubscribe() {} }) } as never,
		{ attach() {} } as never,
		runs,
		{} as never,
		{} as never,
		prisma,
		{} as never,
		{ isEnabled: async () => true, capture: async () => {} } as never,
		none, none, none, none, none, none, none,
		new ThreadQueue(prisma),
	);
	const told = vi.fn();
	vi.spyOn(dispatch["dispatcher"], "run").mockImplementation(((of: string) =>
		of === id ? { cancel: told } : null) as never);
	return {
		told,
		stop: () => stopThread(runs, dispatch, { id, status: "running" }, null, root),
		stopCommitted: () =>
			outside.prepare("SELECT stopRequestedAt FROM threads WHERE id = ?").pluck().get(id) !== null,
	};
}

/** A transaction whose COMMIT a deferred foreign key refuses, with `behind` started while it is open. */
async function refusedCommit<T>(behind: () => Promise<T>): Promise<PromiseSettledResult<T>> {
	let queued: Promise<PromiseSettledResult<T>[]> | undefined;
	const transaction = prisma.$transaction(async (tx) => {
		await tx.$executeRaw`PRAGMA defer_foreign_keys = ON`;
		await tx.turnInput.create({
			data: { id: randomUUID(), threadId: randomUUID(), seq: 1, attempt: 1, parts: "[]", chars: 0 },
		});
		queued = Promise.allSettled([behind()]);
	});
	await expect(transaction).rejects.toThrow("ForeignKeyConstraintViolation");
	const [result] = (await queued) ?? [];
	if (!result) throw new Error("nothing was queued behind the transaction");
	return result;
}

it("commits a Stop that waited behind a transaction whose COMMIT was refused, and tells the run once", async () => {
	const b = await running();

	expect(await refusedCommit(b.stop)).toEqual({ status: "fulfilled", value: { asked: true } });
	expect(b.stopCommitted()).toBe(true);
	expect(b.told).toHaveBeenCalledTimes(1);
});

it("refuses a Stop that waited behind a transaction that could not be ended, and records it after a reconnect", async () => {
	const b = await running();
	writeFileSync(faults, "ROLLBACK");

	expect(await refusedCommit(b.stop)).toEqual({
		status: "rejected",
		reason: expect.objectContaining({
			message: expect.stringContaining("The SQLite connection was closed because a transaction could not be ended"),
		}),
	});
	expect(readFileSync(faults, "utf8")).toBe("");
	expect([b.stopCommitted(), b.told.mock.calls.length]).toEqual([false, 0]);

	await prisma.$disconnect();
	await prisma.$connect();
	expect(await b.stop()).toEqual({ asked: true });
	expect([b.stopCommitted(), b.told.mock.calls.length]).toEqual([true, 1]);
});

it("ends a shutdown after a transaction that could not be ended: the append behind it is refused, nothing reopens SQLite, and the next start appends", async () => {
	await startService(prisma);
	await startService(runs);
	const { id } = await prisma.thread.create({ data: { status: "running", harness: "opencode" } });
	const append = (seq: number, on = runs) =>
		on.appendEvents(id, [
			{ kind: "agent_step", runId: id, branchId: "main", path: [], seq, ts: new Date().toISOString(), text: `step ${seq}`, toolCalls: [] },
		]);
	const stored = () => outside.prepare("SELECT seq FROM thread_events WHERE threadId = ? ORDER BY seq").pluck().all(id);
	writeFileSync(faults, "ROLLBACK");

	expect(await refusedCommit(() => append(1))).toEqual({
		status: "rejected",
		reason: expect.objectContaining({
			message: expect.stringContaining("The SQLite connection was closed because a transaction could not be ended"),
		}),
	});
	const calls: string[] = [];
	const unobserve = observeSqliteCalls((kind) => calls.push(kind));
	await stopService(runs);
	await stopService(prisma);
	await expect(append(2)).rejects.toThrow("PrismaLens is stopping");
	await expect(prisma.thread.count()).rejects.toThrow("PrismaLens is stopping");
	unobserve();
	expect(calls).toEqual(["dispose"]);
	expect(stored()).toEqual([]);

	await startService(prisma);
	expect(await append(3, new ThreadRunsService(prisma, resets))).toEqual({ inserted: 1, duplicates: 0 });
	expect(stored()).toEqual([3]);
});
