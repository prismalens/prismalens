// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A Stop pressed while a transaction is open that SQLite then fails: it is stored and reaches the agent, or it is refused. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { failNextStatement, faultFile, reconnectDatabase, stopIsStored, transactionWithRefusedCommit } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 90_000 });

// The production worker, with a preload that can fail a statement of its connection.
vi.mock(import("node:worker_threads"), async (original) => {
	const { workerThreadsThatCanFail } = await import("./support/helpers-queue-stop.js");
	return workerThreadsThatCanFail(await original());
});

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
});
afterAll(() => pl.dispose());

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
		stored: () => stopIsStored(pl, id),
		/** Whether a cancel reached the agent: one Stop may send several. */
		told: () => cancels() > before,
		status: async () => (await pl.thread(id)).status,
	};
}

/** Opens a transaction, runs `behind` while it is open, then has a deferred foreign key refuse its COMMIT. */
async function refusedCommit<T>(behind: () => Promise<T>): Promise<T> {
	const { transaction, pressed } = transactionWithRefusedCommit(pl, behind);
	await expect(transaction).rejects.toThrow("ForeignKeyConstraintViolation");
	const waited = pressed();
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
	failNextStatement(pl, "ROLLBACK");

	expect(await refusedCommit(run.press)).toBe(503);

	expect(readFileSync(faultFile(pl), "utf8")).toBe("");
	expect([run.stored(), run.told()]).toEqual([false, false]);
	await reconnectDatabase(pl);
	expect(await run.press()).toBe(200);
	expect(run.stored()).toBe(true);
	await eventually(run.status, (s) => s === "cancelled", "the thread to be cancelled", 30_000);
	expect(run.told()).toBe(true);
});
