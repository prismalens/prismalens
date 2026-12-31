// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A Stop pressed while a transaction is open that SQLite then fails: it is stored and reaches the agent, or it is refused. */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import Database from "better-sqlite3";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 90_000 });

// The production worker, with a preload that can fail a statement of its connection.
vi.mock(import("node:worker_threads"), async (original) => {
	const actual = await original();
	const faults = new URL("../../src/store/__fixtures__/sqlite-faults.mjs", import.meta.url);
	class Worker extends actual.Worker {
		constructor(file: string | URL, options?: ConstructorParameters<typeof actual.Worker>[1]) {
			super(file, String(file).includes("sqlite") ? { ...options, execArgv: ["--import", faults.href] } : options);
		}
	}
	return { ...actual, Worker };
});

const pl = new ScenarioApp();
const data = join(pl.workspace, "data", "data");
const faults = join(data, "faults");

beforeAll(async () => {
	await pl.boot();
});
afterAll(() => pl.dispose());

/** The Stop as stored, read from the file itself: an uncommitted write does not show. */
function stopStored(id: string): boolean {
	// The app's own SQLite: a second copy in one process ignores its locks and can crash it on Linux.
	// https://sqlite.org/howtocorrupt.html#multiple_copies_of_sqlite_linked_into_the_same_application
	const file = new Database(join(data, "prismalens.db"), { readonly: true });
	try {
		const stop = file.prepare<[string], { at: number | string | null }>("SELECT stopRequestedAt AS at FROM threads WHERE id = ?");
		return (stop.get(id)?.at ?? null) !== null;
	} finally {
		file.close();
	}
}

/** A thread whose agent does nothing until it is cancelled. */
async function running() {
	const cancels = () => {
		const file = join(pl.fakeState, "cancels.jsonl");
		return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
	};
	const before = cancels();
	const id = await pl.startChat("wait here fake-session:waits-for-stop", "auto");
	await eventually(
		() => pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`),
		(page) => page.events.some((e) => e.kind === "tool_result" && e.result.toolCallId === "toolu_waits"),
		"the run to reach its held step",
		30_000,
	);
	const { rootRequestId } = await pl.api<{ rootRequestId?: string }>(threadPath(id));
	return {
		press: async () => (await pl.fetchAs("POST", `${threadPath(id)}/cancel`, { rootRequestId })).status,
		stored: () => stopStored(id),
		/** Whether a cancel reached the agent: one Stop may send several. */
		told: () => cancels() > before,
		status: async () => (await pl.thread(id)).status,
	};
}

/** Opens a transaction, runs `behind` while it is open, then has a deferred foreign key refuse its COMMIT. */
async function refusedCommit<T>(behind: () => Promise<T>): Promise<T> {
	let waited: Promise<T> | undefined;
	const transaction = pl.running().prisma.$transaction(async (tx) => {
		await tx.$executeRaw`PRAGMA defer_foreign_keys = ON`;
		await tx.turnInput.create({
			data: { id: randomUUID(), threadId: randomUUID(), seq: 1, attempt: 1, parts: "[]", chars: 0 },
		});
		waited = behind();
		// The press is on its way: its first query now waits for this transaction.
		await new Promise((done) => setTimeout(done, 250));
	});
	await expect(transaction).rejects.toThrow("ForeignKeyConstraintViolation");
	if (!waited) throw new Error("nothing was pressed while the transaction was open");
	return waited;
}

it("stores a Stop pressed behind a transaction whose COMMIT was refused, and the agent is told", async () => {
	const run = await running();

	expect(await refusedCommit(run.press)).toBe(200);

	expect(run.stored()).toBe(true);
	await eventually(run.status, (s) => s === "cancelled", "the thread to be cancelled", 30_000);
	expect(run.told()).toBe(true);
});

it("refuses a Stop pressed behind a transaction that could not be ended, and takes it once the database is back", async () => {
	const run = await running();
	writeFileSync(faults, "ROLLBACK");

	expect(await refusedCommit(run.press)).toBe(503);

	expect(readFileSync(faults, "utf8")).toBe("");
	expect([run.stored(), run.told()]).toEqual([false, false]);
	const { prisma } = pl.running();
	await prisma.$disconnect();
	await prisma.$connect();
	expect(await run.press()).toBe(200);
	expect(run.stored()).toBe(true);
	await eventually(run.status, (s) => s === "cancelled", "the thread to be cancelled", 30_000);
	expect(run.told()).toBe(true);
});
