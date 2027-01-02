// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { observeSqliteCalls } from "../../store/index.js";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { ThreadRunsService } from "./thread-runs.service.js";

vi.setConfig({ testTimeout: 20_000 });

const prisma = new PrismaService();
const resets = { isResetting: () => false, resetGeneration: () => 0, resetSince: () => false } as never;

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
}, 120_000);
afterAll(() => prisma.$disconnect());

const thread = async () => (await prisma.thread.create({ data: { status: "running", harness: "opencode" } })).id;
const step = (seq: number, over: { branchId?: string; path?: string[] } = {}): CanonicalEvent => ({
	kind: "agent_step",
	runId: "33333333-3333-4333-8333-333333333333",
	branchId: over.branchId ?? "main",
	path: over.path ?? [],
	seq,
	label: null,
	ts: "2026-07-05T00:00:00.000Z",
	text: `step ${seq}`,
	toolCalls: [],
});
const keys = (events: readonly CanonicalEvent[]) => events.map((e) => `${e.branchId}:${e.seq}`);
/** A promise and the function that settles it. */
function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

describe("appendEvents", () => {
	it("stores a batch of ten events in one transaction and one commit, and writes nothing outside it", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const calls: string[] = [];
		const unobserve = observeSqliteCalls((kind, _waited, _ahead, detail) =>
			calls.push(detail.sql ? (detail.sql.trimStart().split(/\s/)[0] ?? "") : kind),
		);

		const result = await runs.appendEvents(
			id,
			Array.from({ length: 10 }, (_, i) => step(i + 1)),
		);

		unobserve();
		expect(result).toEqual({ inserted: 10, duplicates: 0 });
		expect(calls.filter((call) => call !== "SELECT")).toEqual(["startTransaction", "UPDATE", "INSERT", "COMMIT", "commit"]);
		expect(await prisma.threadEvent.count({ where: { threadId: id } })).toBe(10);
	});

	it("hands each reader only the newly stored events, and one reader's failure neither fails the append nor keeps the next reader from them", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const heard: Array<[string, string[]]> = [];
		runs.onEventsAppended(async () => {
			throw new Error("a reader failed");
		});
		runs.onEventsAppended(async (threadId, events) => void heard.push([threadId, keys(events)]));

		const first = await runs.appendEvents(id, [step(1), step(2)]);
		const second = await runs.appendEvents(id, [step(2), step(3)]);
		const third = await runs.appendEvents(id, [step(1), step(3)]);

		expect([first, second, third]).toEqual([
			{ inserted: 2, duplicates: 0 },
			{ inserted: 1, duplicates: 1 },
			{ inserted: 0, duplicates: 2 },
		]);
		expect(heard).toEqual([
			[id, ["main:1", "main:2"]],
			[id, ["main:3"]],
		]);
	});

	it("tells a thread's streams of a commit once for a batch that stored something, and not for duplicates alone", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const told: string[] = [];
		runs.onCommit(id, (what) => told.push(what));

		await runs.appendEvents(id, [step(1), step(2)]);
		await runs.appendEvents(id, [step(1), step(2)]);

		expect(told).toEqual(["commit"]);
	});

	it("names to onStored every event of a stored batch, new or already held, and none of a batch that failed", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const gone = "00000000-0000-4000-8000-000000000000";
		const named: string[][] = [];
		const naming = () => {
			const batch: string[] = [];
			named.push(batch);
			return (event: CanonicalEvent) => void batch.push(`${event.branchId}:${event.seq}`);
		};

		await runs.appendEvents(id, [step(1), step(2)], naming());
		await runs.appendEvents(id, [step(2), step(3)], naming());
		const failed = runs.appendEvents(gone, [step(1), step(2)], naming());

		await expect(failed).rejects.toThrow(`Thread ${gone} no longer exists`);
		expect(named).toEqual([["main:1", "main:2"], ["main:2", "main:3"], []]);
		expect(await prisma.threadEvent.count({ where: { threadId: gone } })).toBe(0);
	});

	it("tells readers and streams of a stored batch whose onStored hook threw, and rejects with what the hook threw", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const heard: string[][] = [];
		const told: string[] = [];
		runs.onEventsAppended(async (_threadId, events) => void heard.push(keys(events)));
		runs.onCommit(id, (what) => told.push(what));

		const appending = runs.appendEvents(id, [step(1), step(2)], () => {
			throw new Error("the hook failed");
		});

		await expect(appending).rejects.toThrow("the hook failed");
		expect(heard).toEqual([["main:1", "main:2"]]);
		expect(told).toEqual(["commit"]);
		expect(await prisma.threadEvent.count({ where: { threadId: id } })).toBe(2);
	});

	it("stores a batch's events when the sub-agent row one of them names cannot be written", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		// A time that is no time: the row's start cannot be stored, the event itself can.
		const started = { ...step(2), kind: "subagent", phase: "started", sessionId: "sub-unwritable", ts: "no time" };

		const result = await runs.appendEvents(id, [step(1), started as unknown as CanonicalEvent]);

		expect(result).toEqual({ inserted: 2, duplicates: 0 });
		expect(
			await prisma.threadEvent.findMany({ where: { threadId: id }, select: { seq: true }, orderBy: { seq: "asc" } }),
		).toEqual([{ seq: 1 }, { seq: 2 }]);
		expect(await prisma.subagentSession.count({ where: { threadId: id } })).toBe(0);
	});
});

describe("lastEventSeq", () => {
	it("counts an append that is still waiting for its turn to write", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const [began, started, waiting, release] = [gate(), gate(), gate(), gate()];
		const holding = prisma.$transaction(async (tx) => {
			await tx.thread.count();
			began.open();
			await started.opened;
			// Goes on once the append's transaction is in line behind this one.
			let ahead = 0;
			const unobserve = observeSqliteCalls((_kind, _waited, inLine) => {
				ahead = inLine;
			});
			while (ahead < 1) await tx.thread.count();
			unobserve();
			waiting.open();
			await release.opened;
		});
		await began.opened;
		const appending = runs.appendEvents(id, [step(1), step(2)]);
		started.open();
		await waiting.opened;

		const last = runs.lastEventSeq(id);
		release.open();

		expect(await last).toBe(2);
		expect(await appending).toEqual({ inserted: 2, duplicates: 0 });
		await holding;
	});
});

describe("getEvents", () => {
	it("returns the stored events in order with no next cursor when they fit the page", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		await runs.appendEvents(id, [step(2), step(1)]);

		const page = await runs.getEvents(id, undefined, 100);

		expect(page).toEqual({ events: [step(1), step(2)], nextCursor: null });
	});

	it("starts after the cursor and names the next one when more events follow", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		await runs.appendEvents(id, [step(1), step(2), step(3)]);

		const page = await runs.getEvents(id, 1, 1);

		expect(page).toEqual({ events: [step(2)], nextCursor: 2 });
	});

	it("never splits the events of one seq across two pages", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const b = (seq: number, branchId: string) => step(seq, { branchId });
		await runs.appendEvents(id, [b(1, "b1"), b(1, "b2"), b(2, "b1"), b(2, "b2")]);

		const first = await runs.getEvents(id, undefined, 3);
		const second = await runs.getEvents(id, first.nextCursor ?? undefined, 3);

		expect([keys(first.events), first.nextCursor]).toEqual([["b1:1", "b2:1"], 1]);
		expect([keys(second.events), second.nextCursor]).toEqual([["b1:2", "b2:2"], null]);
	});

	it("returns whole a seq whose events outnumber the page", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		await runs.appendEvents(id, [step(4), ...["b1", "b2", "b3"].map((branchId) => step(5, { branchId }))]);

		const page = await runs.getEvents(id, 4, 1);

		expect([keys(page.events), page.nextCursor]).toEqual([["b1:5", "b2:5", "b3:5"], 5]);
	});

	it("leaves out a stored row that is not an event", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		await prisma.threadEvent.create({ data: { threadId: id, seq: 1, branchId: "main", event: "not json{" } });
		await runs.appendEvents(id, [step(2)]);

		const page = await runs.getEvents(id, undefined, 100);

		expect(page).toEqual({ events: [step(2)], nextCursor: null });
	});

	it("returns only the kinds asked for", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		const ended: CanonicalEvent = { ...step(2), kind: "error", message: "the agent stopped answering" } as CanonicalEvent;
		await runs.appendEvents(id, [step(1), ended, step(3)]);

		const page = await runs.getEvents(id, undefined, 100, ["error"]);

		expect(keys(page.events)).toEqual(["main:2"]);
	});
});

describe("subagentEvents", () => {
	it("returns the events of a sub-agent's lane and of lanes nested in it, in order, and not another lane's", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		await runs.appendEvents(id, [
			step(1, { path: ["sub-123"] }),
			step(2, { path: ["other-456"] }),
			step(3, { path: ["sub-123", "nested"] }),
			step(4),
		]);

		const found = await runs.subagentEvents(id, "sub-123");

		expect({ keys: keys(found.events), capped: found.capped }).toEqual({ keys: ["main:1", "main:3"], capped: false });
	});

	it("returns the first 2,000 events of a longer lane and says it was capped", async () => {
		const runs = new ThreadRunsService(prisma, resets);
		const id = await thread();
		await runs.appendEvents(
			id,
			Array.from({ length: 2_005 }, (_, i) => step(i + 1, { path: ["sub-long"] })),
		);

		const found = await runs.subagentEvents(id, "sub-long");

		expect({ count: found.events.length, last: found.events.at(-1)?.seq, capped: found.capped }).toEqual({
			count: 2_000,
			last: 2_000,
			capped: true,
		});
	});
});
