// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import { SHUTDOWN_REASON } from "../dispatch/run-abort.js";
import { runQueue } from "./run-queue.js";
import { ThreadQueue } from "./thread-queue.js";

vi.setConfig({ testTimeout: 10_000 });

const prisma = new PrismaService();
const queue = new ThreadQueue(prisma);

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
});
afterAll(async () => {
	await prisma.$disconnect();
});

const thread = async () =>
	(await prisma.thread.create({ data: { status: "running", title: "A thread", harness: "claude-code" } })).id;
type AddInput = Parameters<ThreadQueue["add"]>[1];
const put = async (threadId: string, text: string, over: Partial<AddInput> = {}) =>
	(await prisma.$transaction((tx) => queue.add(tx, { threadId, text, sender: { kind: "person" }, ...over }))).item;

type Opts = Parameters<typeof runQueue>[1];
const portFor = (threadId: string, over: Partial<Opts> = {}) =>
	runQueue(queue, {
		threadId,
		jobId: `job-${threadId}`,
		signal: new AbortController().signal,
		onInterrupt: () => () => {},
		...over,
	});

const row = (id: string) => prisma.queueItem.findUniqueOrThrow({ where: { id } });
const attempts = (itemId: string) => prisma.queueAttempt.findMany({ where: { itemId } });
const texts = async (threadId: string) => (await queue.waiting(threadId)).map((i) => i.text);

/** One claimed and started item, with another behind it. */
async function running(over: Partial<Opts> = {}) {
	const t = await thread();
	const item = await put(t, "first");
	await put(t, "second");
	const port = portFor(t, over);
	expect((await port.claim())?.id).toBe(item.id);
	await port.started([item.id], 7);
	return { t, item, port };
}

describe("runQueue", () => {
	it("gives a message its sender's name and link, as they were when it was sent", async () => {
		const t = await thread();
		const id = await thread();
		const sender = { kind: "thread", id, name: "A thread", link: `/threads/${id}` } as const;
		await put(t, "use the new token", { sender });
		await prisma.thread.update({ where: { id }, data: { title: "Renamed since" } });

		expect((await portFor(t).claim())?.origin).toEqual(sender);
	});

	it("claims the thread's next message for its job", async () => {
		const t = await thread();
		const item = await put(t, "go");

		const got = await portFor(t).claim();

		expect(got).toMatchObject({ id: item.id, text: "go", origin: { kind: "person" } });
		expect((await attempts(item.id)).map((a) => a.jobId)).toEqual([`job-${t}`]);
	});

	it("puts a message that never went out back to waiting in its old place", async () => {
		const { t, item, port } = await running();

		await port.ended([item.id], { sent: false, outcome: "failed" });

		expect((await row(item.id)).state).toBe("waiting");
		expect(await texts(t)).toEqual(["first", "second"]);
	});

	it("says which turn runs, and none once it ended", async () => {
		const turns: (number | null)[] = [];
		const { item, port } = await running({ onTurn: (id) => turns.push(id) });

		await port.ended([item.id], { sent: true, outcome: "done" });

		expect(turns).toEqual([7, null]);
	});

	it("says a turn runs only once its message is recorded as that turn's", async () => {
		const t = await thread();
		const item = await put(t, "first");
		const order: string[] = [];
		const port = portFor(t, { onTurn: (id) => order.push(`turn ${id}`) });
		await port.claim();
		const atTurn = queue.atTurn.bind(queue);
		const spy = vi.spyOn(queue, "atTurn").mockImplementationOnce(async (...args) => {
			await atTurn(...args);
			order.push("recorded");
		});

		await port.started([item.id], 7);
		spy.mockRestore();

		expect(order).toEqual(["recorded", "turn 7"]);
	});

	it("adds the notes to a later message of the run, and says they were told once its turn starts", async () => {
		const told: string[] = [];
		const notes = async () => [{ text: "It was edited.", told: () => told.push("yes") }];
		const { item, port } = await running({ notes });
		await port.ended([item.id], { sent: true, outcome: "done" });

		const later = await port.claim();

		expect([later?.text, later?.context?.addendum, told]).toEqual(["second", "It was edited.", []]);
		await port.started([later?.id as string], 9);
		expect(told).toEqual(["yes"]);
	});

	it.each(["done", "stopped", "failed"] as const)("closes the attempt with %s", async (outcome) => {
		const { t, item, port } = await running();

		await port.ended([item.id], { sent: true, outcome });

		expect((await attempts(item.id)).map((a) => a.endCause)).toEqual([outcome]);
		expect(await queue.cutByLimit(t)).toBeNull();
	});

	it.each(["usage_limit", "rate_limited", "overloaded", "out_of_credit", "key_rejected", "spend_cap"])(
		"leaves the attempt open as a usage limit after a %s failure",
		async (mode) => {
			const { t, item, port } = await running();
			const failure = { mode } as Parameters<typeof port.ended>[1]["failure"];

			await port.ended([item.id], { sent: true, outcome: "failed", failure });

			expect((await attempts(item.id)).map((a) => a.endCause)).toEqual(["usage_limit"]);
			expect((await queue.cutByLimit(t))?.id).toBe(item.id);
		},
	);

	it.each([
		{ name: "a finished turn", end: { sent: true, outcome: "done" } },
		{ name: "an unsent one", end: { sent: false, outcome: "failed" } },
	] as const)("changes nothing on $name once the signal says shutdown", async ({ end }) => {
		const stop = new AbortController();
		const { item, port } = await running({ signal: stop.signal });
		const before = { item: await row(item.id), attempts: await attempts(item.id) };

		stop.abort(SHUTDOWN_REASON);
		await port.ended([item.id], end);

		expect({ item: await row(item.id), attempts: await attempts(item.id) }).toEqual(before);
	});

	it("passes over a next-pause item on the run's first claim and takes it once a turn has started", async () => {
		const t = await thread();
		const paused = await put(t, "at the next pause", { extras: { waitForRun: true } });
		const plain = await put(t, "plain");
		const port = portFor(t);

		expect((await port.claim())?.id).toBe(plain.id);
		await port.started([plain.id], 1);
		await port.ended([plain.id], { sent: true, outcome: "done" });

		expect((await port.claim())?.id).toBe(paused.id);
	});
});

describe("what a message's quotes and references add", () => {
	const quotes = [{ source: { threadId: "22222222-2222-4222-8222-222222222222", kind: "transcript" }, text: "pool" }];
	const references = [{ kind: "file", id: "src/pool.ts", label: "pool.ts" }];
	const compose = (async (input, threadId) => ({
		...input,
		addendum: `composed for ${threadId}`,
	})) as NonNullable<Opts["compose"]>;

	it.each([
		{ name: "quotes, composed now", extras: { quotes }, context: { quotes }, composed: true },
		{ name: "references, composed now", extras: { references }, context: { references }, composed: true },
		{ name: "quotes and the addendum they were sent with", extras: { quotes, addendum: "> pool" }, context: { quotes, addendum: "> pool" }, composed: false },
		{ name: "neither, and no context", extras: {}, context: undefined, composed: false },
	])("claims an item with $name", async ({ extras, context, composed }) => {
		const t = await thread();
		const item = await put(t, "why?", { extras: extras as AddInput["extras"] });

		const got = await portFor(t, { compose }).claim();

		expect(got?.id).toBe(item.id);
		expect(got?.context).toEqual(composed ? { ...context, addendum: `composed for ${t}` } : context);
	});

	it("leaves the item waiting and rejects the claim when compose throws", async () => {
		const t = await thread();
		const item = await put(t, "why?", { extras: { quotes } as AddInput["extras"] });
		const compose = (async () => {
			throw new Error("cannot compose");
		}) as NonNullable<Opts["compose"]>;

		await expect(portFor(t, { compose }).claim()).rejects.toThrow("cannot compose");

		expect((await row(item.id)).state).toBe("waiting");
		expect(await texts(t)).toEqual(["why?"]);
	});
});

describe("what the run is at", () => {
	const claim = "loop#1";
	/** A run that has the thread's job, past its first message, with `second` next in line. */
	async function going() {
		const { t, port } = await running({ claim });
		await prisma.job.create({ data: { id: `job-${t}`, threadId: t, payload: "{}", status: "running", claimedBy: claim } });
		const second = (await queue.waiting(t))[0] as { id: string };
		return { t, port, second };
	}
	const root = async (t: string) => (await prisma.job.findUniqueOrThrow({ where: { threadId: t } })).root;

	it("becomes the next message with its hand-over", async () => {
		const { t, port, second } = await going();
		expect(await root(t)).toBeNull();
		const hint = vi.spyOn(liveChanges, "noteTopic");
		onTestFinished(() => hint.mockRestore());
		expect((await port.claim())?.id).toBe(second.id);
		expect(await root(t)).toBe(second.id);
		expect(hint.mock.calls).toContainEqual(["threadRuns", t]);
	});

	it("becomes a message sent into the run once its turn starts", async () => {
		const { t, port } = await going();
		const hint = vi.spyOn(liveChanges, "noteTopic");
		onTestFinished(() => hint.mockRestore());
		await port.started(["steered"], 9);
		expect(await root(t)).toBe("steered");
		expect(hint.mock.calls).toContainEqual(["threadRuns", t]);
	});

	it.each([
		{ why: "asked to stop", data: { stopRequestedAt: new Date(0) }, by: claim },
		{ why: "whose job another run has", data: {}, by: "loop#2" },
	])("stays as it was for a run $why, and the next message stays in line", async ({ data, by }) => {
		const { t, port, second } = await going();
		await prisma.thread.update({ where: { id: t }, data });
		await prisma.job.update({ where: { threadId: t }, data: { claimedBy: by } });
		expect(await port.claim()).toBeNull();
		await port.started(["steered"], 9);
		expect(await root(t)).toBeNull();
		expect((await queue.waiting(t)).map((i) => i.id)).toEqual([second.id]);
	});
});
