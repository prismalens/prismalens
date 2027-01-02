// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startService, stopService } from "../../../test/support/running.js";
import { getConfig } from "../../host/config/index.js";
import { observeSqliteCalls } from "../../store/index.js";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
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

/** A promise and the function that settles it. */
function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

/**
 * A transaction whose COMMIT a deferred foreign key refuses, with `behind` started while it is open.
 * The test starts `behind`, not the transaction: store work started inside one is refused at once.
 */
async function refusedCommit<T>(behind: () => Promise<T>): Promise<PromiseSettledResult<T>> {
	const [open, started] = [gate(), gate()];
	const transaction = prisma.$transaction(async (tx) => {
		await tx.$executeRaw`PRAGMA defer_foreign_keys = ON`;
		await tx.turnInput.create({
			data: { id: randomUUID(), threadId: randomUUID(), seq: 1, attempt: 1, parts: "[]", chars: 0 },
		});
		open.open();
		await started.opened;
		// Ends only once `behind` is in line for the connection this transaction holds.
		let ahead = 0;
		const unobserve = observeSqliteCalls((_kind, _waited, inLine) => {
			ahead = inLine;
		});
		while (ahead < 1) await tx.thread.count();
		unobserve();
	});
	const refused = expect(transaction).rejects.toThrow("ForeignKeyConstraintViolation");
	await open.opened;
	const queued = Promise.allSettled([behind()]);
	started.open();
	await refused;
	const [result] = await queued;
	if (!result) throw new Error("nothing was queued behind the transaction");
	return result;
}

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
