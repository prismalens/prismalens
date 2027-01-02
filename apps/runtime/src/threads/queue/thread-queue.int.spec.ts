// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { MessageOrigin } from "@prismalens/wire";
import { prisma as raw } from "../../store/index.js";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { QueueRequestConflict, ThreadQueue, UNDO_TAKE_BACK_MS } from "./thread-queue.js";
import { LIMIT_CUT } from "./turn-messages.js";

vi.setConfig({ testTimeout: 10_000 });

const NOW = new Date("2026-03-01T12:00:00.000Z");
const person: MessageOrigin = { kind: "person" };
const schedule: MessageOrigin = { kind: "schedule", id: "cron-1", name: "nightly" };
const agent: MessageOrigin = { kind: "thread", id: "thread-9", name: "Helper" };

const prisma = new PrismaService();
const queue = new ThreadQueue(prisma);

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
});
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});
afterEach(() => {
	vi.useRealTimers();
});

const thread = async () =>
	(await prisma.thread.create({ data: { status: "completed", title: "A thread", harness: "claude-code" } })).id;

type AddInput = Parameters<ThreadQueue["add"]>[1];
const add = (threadId: string, text: string, over: Partial<AddInput> = {}) =>
	prisma.$transaction((tx) => queue.add(tx, { threadId, text, sender: person, ...over }));
const put = async (threadId: string, text: string, over: Partial<AddInput> = {}) => (await add(threadId, text, over)).item;

const texts = async (threadId: string) => (await queue.waiting(threadId)).map((i) => i.text);
const next = (threadId: string, running = false) => prisma.$transaction((tx) => queue.next(tx, threadId, { running }));
const claim = (threadId: string, over: { jobId?: string; turnSeq?: number; running?: boolean } = {}) =>
	queue.claim(threadId, { jobId: "job-1", turnSeq: 1, running: false, ...over });
const row = (id: string) => prisma.queueItem.findUniqueOrThrow({ where: { id } });
const attempts = (itemId: string) => prisma.queueAttempt.findMany({ where: { itemId } });
const ended = (jobId: string, turnSeq: number, cause: string) =>
	prisma.$transaction((tx) => queue.turnEnded(tx, { jobId, turnSeq }, cause as Parameters<ThreadQueue["turnEnded"]>[2]));

describe("a message handed over inside a turn", () => {
	const inTurn = (threadId: string) => queue.claimMidTurn(threadId, { jobId: "job-1" }, () => true);
	/** A turn of "own" that was given "extra" while it worked. */
	async function working() {
		const t = await thread();
		const own = await put(t, "own");
		const extra = await put(t, "extra");
		await claim(t);
		expect((await inTurn(t))?.id).toBe(extra.id);
		return { t, own, extra };
	}
	const given = (id: string) => queue.atTurn([id], { jobId: "job-1", turnSeq: 1 });
	const left = async () => (await queue.backUnread()).map((i) => i.text);

	it("leaves the turn to the message that started it, for a recovery and a usage limit's resume", async () => {
		const { t, own, extra } = await working();
		await given(extra.id);
		expect((await queue.lastHandOver("job-1", NOW))?.item.id).toBe(own.id);

		await queue.read(extra.id);
		await ended("job-1", 1, LIMIT_CUT);

		expect((await queue.cutByLimit(t))?.id).toBe(own.id);
		expect(await queue.unread(t)).toEqual([]);
		expect((await attempts(extra.id)).map((a) => [a.endCause, a.turnEndedAt])).toEqual([["done", NOW]]);
	});

	it("waits again in its old place after a restart when it was not read, and stays handed over when it was", async () => {
		const { t, extra } = await working();
		await put(t, "later");
		await given(extra.id);
		await queue.took(extra.id);
		expect(await left()).toEqual([]);
		expect(await texts(t)).toEqual(["extra", "later"]);

		await inTurn(t);
		await given(extra.id);
		await queue.took(extra.id);
		await queue.read(extra.id);
		expect(await left()).toEqual([]);
		expect(await texts(t)).toEqual(["later"]);
		expect((await row(extra.id)).state).toBe("handed_over");
	});

	it("waits again after a restart that came before the agent was called with it", async () => {
		const { t } = await working();
		expect(await left()).toEqual([]);
		expect(await texts(t)).toEqual(["extra"]);
	});

	it("is not sent again after a restart when the agent was called with it and never said it took it", async () => {
		const { t, extra } = await working();
		await given(extra.id);

		expect(await left()).toEqual(["extra"]);
		expect(await texts(t)).toEqual([]);
		expect((await row(extra.id)).state).toBe("handed_over");
		expect(await queue.unread(t)).toEqual([]);
		expect(await left()).toEqual([]);
	});

	it("can't be sent now once its agent has read it, though that is not stored yet", async () => {
		const { t, extra } = await working();
		await given(extra.id);
		await queue.took(extra.id);

		expect(await queue.sendNow(t, extra.id, person, () => false)).toBe(false);
		expect(await row(extra.id)).toMatchObject({ state: "handed_over", nowOrder: null });
		expect(await queue.sendNow(t, extra.id, person, () => true)).toBe(true);
	});

	it("is never one sent now, and nothing behind that one goes first", async () => {
		const t = await thread();
		await put(t, "own");
		await claim(t);
		await put(t, "now", { how: "interrupt" });
		await put(t, "behind");

		expect(
			await queue.claimMidTurn(t, { jobId: "job-1" }, (i) => i.nowOrder === null),
		).toBeNull();
		expect(await texts(t)).toEqual(["now", "behind"]);
	});

	it("does not go while the line is held", async () => {
		const t = await thread();
		await put(t, "own");
		await claim(t);
		await put(t, "waits");
		await queue.pause(t, person, "stop");

		expect(await inTurn(t)).toBeNull();
	});
});

describe("order", () => {
	it("keeps a schedule's, a person's and a thread's messages in the order stored, at one instant and with the clock set back", async () => {
		const t = await thread();
		await put(t, "first", { sender: schedule });
		await put(t, "second", { sender: person });
		vi.setSystemTime(new Date(NOW.getTime() - 3_600_000));
		await put(t, "third", { sender: agent });

		expect(await texts(t)).toEqual(["first", "second", "third"]);
		expect((await next(t))?.text).toBe("first");
	});

	it("gives a message added after the last one was deleted a later place than the deleted one had", async () => {
		const t = await thread();
		await put(t, "kept");
		const gone = await put(t, "gone");
		const { ordinal } = await row(gone.id);
		await prisma.queueItem.delete({ where: { id: gone.id } });
		const later = await put(t, "later");

		expect((await row(later.id)).ordinal).toBeGreaterThan(ordinal);
		expect(await texts(t)).toEqual(["kept", "later"]);
	});
});

describe("Send now", () => {
	const otherAgent: MessageOrigin = { kind: "thread", id: "thread-10", name: "Another" };
	const nowBy = async (id: string) => JSON.parse((await row(id)).nowBy ?? "null") as unknown;

	it("stores after unless asked otherwise", async () => {
		const t = await thread();
		const item = await put(t, "plain");

		expect(await row(item.id)).toMatchObject({ how: "after", nowBy: null });
	});

	it.each([
		{ name: "a person's", sender: person },
		{ name: "a thread's", sender: agent },
		{ name: "a schedule's", sender: schedule },
	])("puts $name message added as interrupt first and names who asked", async ({ sender }) => {
		const t = await thread();
		await put(t, "a");
		await put(t, "b");

		const urgent = await put(t, "urgent", { sender, how: "interrupt" });

		expect(await texts(t)).toEqual(["urgent", "a", "b"]);
		expect((await row(urgent.id)).how).toBe("interrupt");
		expect(await nowBy(urgent.id)).toEqual(sender);
		expect((await claim(t))?.id).toBe(urgent.id);
	});

	it("goes in the order asked, an older message after a newer one, and asking twice keeps the first place", async () => {
		const t = await thread();
		const a = await put(t, "a");
		await put(t, "b");
		const c = await put(t, "c");

		expect(await queue.sendNow(t, c.id, person)).toBe(true);
		expect(await texts(t)).toEqual(["c", "a", "b"]);
		expect(await queue.sendNow(t, a.id, person)).toBe(true);
		await put(t, "d", { how: "interrupt" });
		expect(await texts(t)).toEqual(["c", "a", "d", "b"]);
		await queue.sendNow(t, c.id, person);

		expect(await texts(t)).toEqual(["c", "a", "d", "b"]);
	});

	it("keeps its first place and loses its time when asked again", async () => {
		const t = await thread();
		const a = await put(t, "a", { how: "interrupt", dueAt: new Date(Date.now() + 3_600_000) });
		const { nowOrder } = await row(a.id);

		expect(await queue.sendNow(t, a.id, person)).toBe(true);

		const after = await row(a.id);
		expect([after.dueAt, after.nowOrder]).toEqual([null, nowOrder]);
	});

	it.each(["after", "soon"] as const)("stores how a message goes: %s", async (how) => {
		const item = await put(await thread(), "a", { how });

		expect((await row(item.id)).how).toBe(how);
	});

	it("lets a person use it on anyone's waiting message", async () => {
		const t = await thread();
		await put(t, "mine");
		const theirs = await put(t, "theirs", { sender: agent });
		const timed = await put(t, "timed", { sender: schedule });

		expect([await queue.sendNow(t, theirs.id, person), await queue.sendNow(t, timed.id, person)]).toEqual([true, true]);

		expect(await texts(t)).toEqual(["theirs", "timed", "mine"]);
		expect([await nowBy(theirs.id), await nowBy(timed.id)]).toEqual([person, person]);
	});

	it("lets a thread use it on its own message only", async () => {
		const t = await thread();
		const mine = await put(t, "a person's");
		const other = await put(t, "another thread's", { sender: otherAgent });
		const own = await put(t, "its own", { sender: agent });
		const before = [await row(mine.id), await row(other.id)];

		expect([await queue.sendNow(t, mine.id, agent), await queue.sendNow(t, other.id, agent)]).toEqual([false, false]);
		expect([await row(mine.id), await row(other.id)]).toEqual(before);
		expect(await texts(t)).toEqual(["a person's", "another thread's", "its own"]);

		expect(await queue.sendNow(t, own.id, agent)).toBe(true);
		expect(await texts(t)).toEqual(["its own", "a person's", "another thread's"]);
		expect(await nowBy(own.id)).toEqual(agent);
	});

	it.each([
		{
			name: "added as interrupt",
			ask: async (t: string) => (await put(t, "urgent", { sender: agent, how: "interrupt" })).id,
		},
		{
			name: "sent now later",
			ask: async (t: string) => {
				const { id } = await put(t, "urgent", { sender: agent });
				expect(await queue.sendNow(t, id, agent)).toBe(true);
				return id;
			},
		},
	])("leaves a pause in place for a thread's message $name, which goes first once the person's message ends it", async ({ ask }) => {
		const t = await thread();
		await put(t, "earlier");
		await queue.pause(t, person, "stop");

		const id = await ask(t);

		expect((await queue.pauseOf(t))?.cause).toBe("stop");
		expect(await claim(t)).toBeNull();
		await put(t, "go on");
		expect(await queue.pauseOf(t)).toBeNull();
		expect((await claim(t))?.id).toBe(id);
	});

	it("hands over what a person sends now on a held thread, and the rest after it", async () => {
		const t = await thread();
		await put(t, "earlier");
		const item = await put(t, "wanted", { sender: agent });
		await queue.pause(t, person, "stop");

		expect(await queue.sendNow(t, item.id, person)).toBe(true);

		expect(await queue.pauseOf(t)).toBeNull();
		expect((await claim(t))?.id).toBe(item.id);
		await ended("job-1", 1, "done");
		expect((await claim(t, { jobId: "job-2", turnSeq: 2 }))?.text).toBe("earlier");
	});
});

describe("what is passed over", () => {
	it("passes over an item that is not due until it is", async () => {
		const t = await thread();
		await put(t, "later", { dueAt: new Date(NOW.getTime() + 60_000) });
		await put(t, "now");

		expect((await next(t))?.text).toBe("now");
		vi.setSystemTime(new Date(NOW.getTime() + 60_001));
		expect((await next(t))?.text).toBe("later");
	});

	it("passes over a next-pause item while nothing runs and takes it in a run", async () => {
		const t = await thread();
		await put(t, "at the next pause", { extras: { waitForRun: true } });
		await put(t, "behind it");

		expect((await next(t, false))?.text).toBe("behind it");
		expect((await next(t, true))?.text).toBe("at the next pause");
	});

	it("passes over an item its sender's check holds, showing the reason and since when", async () => {
		const held = new ThreadQueue(prisma);
		const t = await thread();
		const blocked = await put(t, "held", { sender: agent });
		await put(t, "free");
		held.checkBefore("thread", async (_tx, item) => (item.id === blocked.id ? "revoked" : null));

		expect((await held.claim(t, { jobId: "job-h", turnSeq: 1, running: false }))?.text).toBe("free");

		expect(await row(blocked.id)).toMatchObject({ state: "waiting", reason: "revoked", reasonSince: NOW });
		vi.setSystemTime(new Date(NOW.getTime() + 60_000));
		expect(await held.claim(t, { jobId: "job-h", turnSeq: 2, running: false })).toBeNull();
		expect((await row(blocked.id)).reasonSince).toEqual(NOW);
	});
});

describe("claim", () => {
	it("hands the item over with one attempt naming the job and turn", async () => {
		const t = await thread();
		const item = await put(t, "go");

		expect((await claim(t, { jobId: "job-7", turnSeq: 3 }))?.id).toBe(item.id);

		expect((await row(item.id)).state).toBe("handed_over");
		expect((await attempts(item.id)).map((a) => [a.jobId, a.turnSeq, a.handedOverAt])).toEqual([["job-7", 3, NOW]]);
		expect(await texts(t)).toEqual([]);
	});

	it("hands one item over once to two claims at the same time", async () => {
		const t = await thread();
		const item = await put(t, "only");

		const got = await Promise.all([claim(t, { jobId: "job-a" }), claim(t, { jobId: "job-b" })]);

		expect(got.map((g) => g?.id ?? null).sort()).toEqual([item.id, null].sort());
		expect(await attempts(item.id)).toHaveLength(1);
	});

	it("returns the text of an edit made before it", async () => {
		const t = await thread();
		const item = await put(t, "draft");
		expect(await queue.saveEdit(t, item.id, null, { text: "final" })).toMatchObject({ id: item.id, text: "final" });

		expect((await claim(t))?.text).toBe("final");
	});

	it("hands over nothing on a paused thread", async () => {
		const t = await thread();
		const item = await put(t, "waits");
		await queue.pause(t, person, "stop");

		expect(await claim(t)).toBeNull();
		expect((await row(item.id)).state).toBe("waiting");
		expect(await attempts(item.id)).toEqual([]);
	});

	it("never claims a question or lists it as waiting", async () => {
		const t = await thread();
		const asked = await put(t, "which pool?", { sender: agent, kind: "question" });

		expect(await texts(t)).toEqual([]);
		expect(await claim(t)).toBeNull();
		expect(await attempts(asked.id)).toEqual([]);
	});

	it("refuses edit, take back and Send now after the hand-over", async () => {
		const t = await thread();
		const item = await put(t, "gone out");
		await claim(t);

		expect([
			await queue.openEdit(t, item.id, null),
			await queue.saveEdit(t, item.id, null, { text: "changed" }),
			await queue.takeBack(t, item.id),
			await queue.sendNow(t, item.id, person),
		]).toEqual(["gone", "gone", false, false]);

		expect(await row(item.id)).toMatchObject({ state: "handed_over", text: "gone out" });
	});

	it("refuses another thread's item and changes nothing", async () => {
		const t = await thread();
		const other = await thread();
		await put(t, "a");
		const item = await put(t, "b");
		const before = await row(item.id);

		expect([
			await queue.openEdit(other, item.id, null),
			await queue.saveEdit(other, item.id, null, { text: "x" }),
			await queue.takeBack(other, item.id),
			await queue.sendNow(other, item.id, person),
		]).toEqual(["gone", "gone", false, false]);

		expect(await row(item.id)).toEqual(before);
		expect(await texts(t)).toEqual(["a", "b"]);
		expect(await queue.takeBack(t, item.id)).toBe(true);
		expect(await queue.undoTakeBack(other, item.id)).toBe(false);
		expect((await row(item.id)).state).toBe("taken_back");
	});
});

describe("taking back, giving back and preventing", () => {
	it("undoes a take back into the same place within 8 s", async () => {
		expect(UNDO_TAKE_BACK_MS).toBe(8000);
		const t = await thread();
		await put(t, "a");
		const b = await put(t, "b");
		await put(t, "c");
		expect(await queue.takeBack(t, b.id)).toBe(true);
		expect(await texts(t)).toEqual(["a", "c"]);

		vi.setSystemTime(new Date(NOW.getTime() + 7_999));
		expect(await queue.undoTakeBack(t, b.id)).toBe(true);

		expect(await texts(t)).toEqual(["a", "b", "c"]);
	});

	it("refuses to undo a take back after 8 s", async () => {
		const t = await thread();
		const item = await put(t, "a");
		await queue.takeBack(t, item.id);

		vi.setSystemTime(new Date(NOW.getTime() + 8_001));

		expect(await queue.undoTakeBack(t, item.id)).toBe(false);
		expect((await row(item.id)).state).toBe("taken_back");
	});

	it("gives a handed-over item back to its old place", async () => {
		const t = await thread();
		const a = await put(t, "a");
		await put(t, "b");
		await claim(t);

		expect(await prisma.$transaction((tx) => queue.giveBack(tx, a.id))).toBe(true);

		expect((await row(a.id)).state).toBe("waiting");
		expect(await texts(t)).toEqual(["a", "b"]);
	});

	it("ends a prevented item with its reason", async () => {
		const t = await thread();
		const item = await put(t, "a");

		expect(await prisma.$transaction((tx) => queue.prevent(tx, item.id, "agent_refused"))).toBe(true);

		expect(await row(item.id)).toMatchObject({ state: "not_sent", reason: "agent_refused", endedAt: NOW });
		expect(await texts(t)).toEqual([]);
		expect(await claim(t)).toBeNull();
	});
});

describe("a turn's end", () => {
	it("closes that turn's attempt only when it is done", async () => {
		const t = await thread();
		const other = await thread();
		const mine = await put(t, "mine");
		const theirs = await put(other, "theirs");
		await claim(t, { jobId: "job-done", turnSeq: 1 });
		await claim(other, { jobId: "job-other", turnSeq: 1 });

		await ended("job-done", 1, "done");

		expect((await attempts(mine.id)).map((a) => [a.turnEndedAt, a.endCause])).toEqual([[NOW, "done"]]);
		expect((await attempts(theirs.id)).map((a) => [a.turnEndedAt, a.endCause])).toEqual([[null, null]]);
		expect(await queue.cutByLimit(t)).toBeNull();
	});

	/** One item handed over in a turn that a usage limit cut, with another behind it. */
	async function cutThread() {
		const t = await thread();
		const cut = await put(t, "cut");
		await put(t, "behind");
		await claim(t, { jobId: "job-cut", turnSeq: 4 });
		await ended("job-cut", 4, LIMIT_CUT);
		return { t, cut };
	}
	const turns = async (itemId: string) =>
		(await attempts(itemId)).map((a) => ({ jobId: a.jobId, endedAt: a.turnEndedAt }));
	const handAgain = (itemId: string) => queue.handAgain(itemId, { jobId: "job-cut", turnSeq: 9 });
	const open = { jobId: "job-cut", endedAt: null };
	const closed = { jobId: "job-cut", endedAt: NOW };

	it("keeps the attempt a usage limit cut open and names its item, without blocking the next", async () => {
		expect(LIMIT_CUT).toBe("usage_limit");

		const { t, cut } = await cutThread();

		expect(await turns(cut.id)).toEqual([open]);
		expect((await queue.cutByLimit(t))?.id).toBe(cut.id);
		expect((await next(t))?.text).toBe("behind");
	});

	it("hands the cut item over again, ending its attempt and starting another", async () => {
		const { t, cut } = await cutThread();

		expect(await handAgain(cut.id)).toBe(true);

		expect(await turns(cut.id)).toEqual(expect.arrayContaining([closed, open]));
		expect(await attempts(cut.id)).toHaveLength(2);
		expect(await queue.cutByLimit(t)).toBeNull();
	});

	it("drops the cut without a new attempt", async () => {
		const { t, cut } = await cutThread();

		await prisma.$transaction((tx) => queue.dropCut(tx, t));

		expect(await turns(cut.id)).toEqual([closed]);
		expect(await queue.cutByLimit(t)).toBeNull();
	});

	it.each([
		{ name: "a person's", sender: person },
		{ name: "a thread's", sender: agent },
		{ name: "a schedule's", sender: schedule },
	])("keeps the cut, and its item named, when $name new message joins behind it", async ({ sender }) => {
		const { t, cut } = await cutThread();

		await put(t, "new words", { sender });

		expect(await turns(cut.id)).toEqual([open]);
		expect((await queue.cutByLimit(t))?.id).toBe(cut.id);
		expect(await texts(t)).toEqual(["behind", "new words"]);
	});
});

describe("pause", () => {
	const paused = async (t: string) => {
		const p = await queue.pauseOf(t);
		return p && { by: p.by.kind, cause: p.cause, since: new Date(p.since).toISOString() };
	};

	it("lets a person's Stop take over another's pause, which no one else's second pause changes", async () => {
		const t = await thread();
		await queue.pause(t, agent, "failed_run");
		vi.setSystemTime(new Date(NOW.getTime() + 1_000));
		await queue.pause(t, schedule, "stop");
		expect(await paused(t)).toEqual({ by: "thread", cause: "failed_run", since: NOW.toISOString() });

		await queue.pause(t, person, "stop");
		const mine = await paused(t);
		expect([mine?.by, mine?.cause]).toEqual(["person", "stop"]);

		await queue.pause(t, agent, "failed_run");
		expect(await paused(t)).toEqual(mine);
	});

	it.each([
		{ name: "a schedule's message", over: { sender: schedule } },
		{ name: "a question", over: { kind: "question" as const } },
		{ name: "a thread's message", over: { sender: agent } },
	])("stays when $name is added behind what waits", async ({ over }) => {
		const t = await thread();
		await put(t, "waits");
		await queue.pause(t, person, "stop");

		await put(t, "hello", over);

		expect((await queue.pauseOf(t))?.cause).toBe("stop");
		expect(await claim(t)).toBeNull();
	});

	it("holds what was sent past it, after another Stop, until it is pressed again", async () => {
		const t = await thread();
		const item = await put(t, "waits");
		await queue.pause(t, person, "stop");
		await queue.sendNow(t, item.id, person);

		await queue.pause(t, person, "stop");

		expect(await claim(t)).toBeNull();
		expect(await queue.sendNow(t, item.id, person)).toBe(true);
		expect((await claim(t))?.id).toBe(item.id);
	});

	it("holds a message let past an earlier hold that comes back to the line after another Stop", async () => {
		const t = await thread();
		const [unsent, undone] = [await put(t, "never went out"), await put(t, "taken back")];
		await queue.pause(t, person, "stop");
		await queue.sendNow(t, unsent.id, person);
		await queue.sendNow(t, undone.id, person);
		expect((await claim(t))?.id).toBe(unsent.id);
		expect(await queue.takeBack(t, undone.id)).toBe(true);

		await queue.pause(t, person, "stop");
		expect([await queue.back(unsent.id), await queue.undoTakeBack(t, undone.id)]).toEqual([true, true]);

		expect(await texts(t)).toEqual(["never went out", "taken back"]);
		expect(await claim(t)).toBeNull();
	});

	it("is set whole or not at all", async () => {
		const t = await thread();
		await put(t, "sent now", { how: "interrupt" });
		await raw.$executeRawUnsafe(
			`CREATE TRIGGER refuse BEFORE UPDATE OF passesHold ON queue_items WHEN OLD.threadId = '${t}' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
		);
		onTestFinished(async () => void (await raw.$executeRawUnsafe("DROP TRIGGER refuse")));

		const set = await queue.pause(t, person, "stop").then(() => "set", () => "refused");

		expect(set).toBe("refused");
		expect(await queue.pauseOf(t)).toBeNull();
	});
});

describe("request ids", () => {
	const count = (t: string) => prisma.queueItem.count({ where: { threadId: t } });

	it.each([
		{ name: "a person without an id", sender: person },
		{ name: "a thread", sender: agent },
	])("answers the first item again to $name, also after an edit", async ({ sender }) => {
		const t = await thread();
		const requestId = randomUUID();
		const first = await add(t, "do it", { sender, requestId });
		expect(first.replayed).toBe(false);

		const again = await add(t, "do it", { sender, requestId });
		expect([again.replayed, again.item.id]).toEqual([true, first.item.id]);

		await queue.saveEdit(t, first.item.id, null, { text: "do it differently" });
		const afterEdit = await add(t, "do it", { sender, requestId });
		expect([afterEdit.replayed, afterEdit.item.id]).toEqual([true, first.item.id]);
		expect(await count(t)).toBe(1);
	});

	it("refuses the same id with another text or on another thread", async () => {
		const t = await thread();
		const other = await thread();
		const requestId = randomUUID();
		await add(t, "do it", { requestId });

		await expect(add(t, "something else", { requestId })).rejects.toThrow(QueueRequestConflict);
		await expect(add(other, "do it", { requestId })).rejects.toThrow(QueueRequestConflict);

		expect([await count(t), await count(other)]).toEqual([1, 0]);
	});

	it("takes the same id from another sender as a new item", async () => {
		const t = await thread();
		const requestId = randomUUID();
		const mine = await add(t, "do it", { requestId });

		const theirs = await add(t, "do it", { requestId, sender: agent });

		expect(theirs.replayed).toBe(false);
		expect(theirs.item.id).not.toBe(mine.item.id);
		expect(await count(t)).toBe(2);
	});
});

/** The row an edit call answered with; a refusal fails the case. */
const edited = async (answer: ReturnType<ThreadQueue["openEdit"]>) => {
	const got = await answer;
	if (typeof got === "string") throw new Error(`edit refused: ${got}`);
	return got;
};
const open = async (threadId: string, id: string, replaces: string | null = null) =>
	(await edited(queue.openEdit(threadId, id, replaces))).editId as string;
const words = (text: string) => ({ text, attachments: [], quotes: [], references: [] });
const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

describe("an edit of a waiting message", () => {
	it("holds its message while open, so the next one goes and Send now is refused", async () => {
		const t = await thread();
		const item = await put(t, "being edited");
		await put(t, "behind");

		const answer = await edited(queue.openEdit(t, item.id, null));

		expect([answer.id, typeof answer.editId]).toEqual([item.id, "string"]);
		expect(await queue.sendNow(t, item.id, person)).toBe(false);
		expect(await row(item.id)).toMatchObject({ how: "after", nowOrder: null, state: "waiting" });
		expect((await claim(t))?.text).toBe("behind");
		expect(await claim(t, { jobId: "job-2", turnSeq: 2 })).toBeNull();
		expect(await attempts(item.id)).toEqual([]);
	});

	it("keeps unfinished words aside from the message's text", async () => {
		const t = await thread();
		const item = await put(t, "old words");
		const editId = await open(t, item.id);

		await edited(queue.keepEdit(t, item.id, editId, words("half a sen")));

		const kept = await row(item.id);
		expect([kept.text, kept.editId, kept.editedAt]).toEqual(["old words", editId, null]);
		expect(JSON.parse(kept.editDraft ?? "null")).toEqual(words("half a sen"));
	});

	it("sends the old words from the old place after a cancel", async () => {
		const t = await thread();
		const item = await put(t, "old words");
		await put(t, "behind");
		const editId = await open(t, item.id);
		await edited(queue.keepEdit(t, item.id, editId, words("never sent")));

		await edited(queue.cancelEdit(t, item.id, editId));

		expect(await row(item.id)).toMatchObject({ text: "old words", editId: null, editDraft: null, editedAt: null });
		expect(await texts(t)).toEqual(["old words", "behind"]);
		expect((await claim(t))?.text).toBe("old words");
	});

	it("changes the text on save, notes when, and ends the edit", async () => {
		const t = await thread();
		const item = await put(t, "old words");
		const editId = await open(t, item.id);
		await edited(queue.keepEdit(t, item.id, editId, words("new wor")));
		later(5_000);

		await edited(queue.saveEdit(t, item.id, editId, { text: "new words" }));

		expect(await row(item.id)).toMatchObject({
			text: "new words",
			editedAt: new Date(NOW.getTime() + 5_000),
			editId: null,
			editDraft: null,
		});
		expect((await claim(t))?.text).toBe("new words");
	});

	it("belongs to the device that opened it last, and the first one's keep, save and cancel change nothing", async () => {
		const t = await thread();
		const item = await put(t, "old words");
		const first = await open(t, item.id);

		const second = await open(t, item.id, first);

		expect(second).not.toBe(first);
		await edited(queue.keepEdit(t, item.id, second, words("from the second")));
		const before = await row(item.id);
		expect([
			await queue.keepEdit(t, item.id, first, words("from the first")),
			await queue.saveEdit(t, item.id, first, { text: "from the first" }),
			await queue.cancelEdit(t, item.id, first),
		]).toEqual(["moved", "moved", "moved"]);
		expect(await row(item.id)).toEqual(before);
		expect(before.editId).toBe(second);
	});

	it("refuses a plain save while one is open", async () => {
		const t = await thread();
		const item = await put(t, "old words");
		await open(t, item.id);
		const before = await row(item.id);

		expect(await queue.saveEdit(t, item.id, null, { text: "over it" })).toBe("moved");

		expect(await row(item.id)).toEqual(before);
	});

	it("is allowed on a schedule's message", async () => {
		const t = await thread();
		const item = await put(t, "nightly run", { sender: schedule });
		const editId = await open(t, item.id);

		await edited(queue.saveEdit(t, item.id, editId, { text: "x" }));

		expect(await row(item.id)).toMatchObject({ text: "x", senderKind: "schedule", editId: null });
	});

	it("is allowed on a thread's message", async () => {
		const t = await thread();
		const item = await put(t, "from a thread", { sender: agent });
		const editId = await open(t, item.id);

		await edited(queue.saveEdit(t, item.id, editId, { text: "reworded" }));

		expect((await row(item.id)).text).toBe("reworded");
	});

	it("ends when the message is taken back, and undo puts it back with none", async () => {
		const t = await thread();
		const item = await put(t, "words");
		const editId = await open(t, item.id);
		await edited(queue.keepEdit(t, item.id, editId, words("unfinished")));

		expect(await queue.takeBack(t, item.id)).toBe(true);
		expect(await row(item.id)).toMatchObject({ state: "taken_back", editId: null, editDraft: null });
		expect(await queue.undoTakeBack(t, item.id)).toBe(true);

		expect(await row(item.id)).toMatchObject({ state: "waiting", text: "words", editId: null, editDraft: null });
		expect((await claim(t))?.id).toBe(item.id);
	});
});

describe("a hold", () => {
	const otherAgent: MessageOrigin = { kind: "thread", id: "thread-10", name: "Another" };

	it("set by a thread's own Stop lets that thread's next message go, and only that one", async () => {
		const t = await thread();
		await queue.pause(t, agent, "stop");
		await put(t, "another thread's", { sender: otherAgent });
		await put(t, "a schedule's", { sender: schedule });
		await put(t, "its first", { sender: agent });
		await put(t, "its second", { sender: agent });

		expect((await claim(t))?.text).toBe("its first");
		expect(await claim(t, { jobId: "job-2", turnSeq: 2 })).toBeNull();
		expect(await texts(t)).toEqual(["another thread's", "a schedule's", "its second"]);
		expect((await queue.pauseOf(t))?.cause).toBe("stop");
	});

	it.each([
		{ name: "a person's Stop", by: person, cause: "stop" as const },
		{ name: "a failed run", by: agent, cause: "failed_run" as const },
	])("set by $name lets no thread's message through", async ({ by, cause }) => {
		const t = await thread();
		await queue.pause(t, by, cause);
		await put(t, "the thread's", { sender: agent });

		expect(await claim(t)).toBeNull();
		expect(await texts(t)).toEqual(["the thread's"]);
	});

	it("keeps its thread's one message for a message when that thread asks a question first", async () => {
		const t = await thread();
		await queue.pause(t, agent, "stop");
		await put(t, "which pool?", { sender: agent, kind: "question" });
		await put(t, "its message", { sender: agent });

		expect((await claim(t))?.text).toBe("its message");
	});
});

describe("cutting in", () => {
	const otherAgent: MessageOrigin = { kind: "thread", id: "thread-10", name: "Another" };
	const nowBy = async (id: string) => JSON.parse((await row(id)).nowBy ?? "null") as unknown;

	it("puts what a person sends now before what an agent sent now earlier", async () => {
		const t = await thread();
		const mine = await put(t, "the person's");
		await put(t, "the agent's", { sender: agent, how: "interrupt" });

		expect(await queue.sendNow(t, mine.id, person)).toBe(true);

		expect(await texts(t)).toEqual(["the person's", "the agent's"]);
		expect((await claim(t))?.id).toBe(mine.id);
	});

	it("lets the oldest ordinary message go between two agents' cut-ins", async () => {
		const t = await thread();
		await put(t, "oldest");
		await put(t, "younger");
		await put(t, "first cut-in", { sender: agent, how: "interrupt" });
		await put(t, "second cut-in", { sender: otherAgent, how: "interrupt" });
		// All at one instant: the order of the hand-overs must not come from the clock.
		const go = async (turnSeq: number) => (await claim(t, { jobId: `job-${turnSeq}`, turnSeq }))?.text;
		const order = ["first cut-in", "oldest", "second cut-in", "younger"];
		const shown = async () => (await queue.inTurn(t)).map((i) => i.text);

		expect([await shown(), await go(1)]).toEqual([order, order[0]]);
		expect([await shown(), await go(2)]).toEqual([order.slice(1), order[1]]);
		expect([await shown(), await go(3)]).toEqual([order.slice(2), order[2]]);
		expect([await shown(), await go(4)]).toEqual([order.slice(3), order[3]]);
		const times = (await prisma.queueAttempt.findMany({ where: { item: { threadId: t } }, orderBy: { turnSeq: "asc" } })).map(
			(x) => x.handedOverAt.getTime() - NOW.getTime(),
		);
		expect(times).toEqual([0, 1, 2, 3]);
	});

	it("lets the oldest ordinary message that can go take that turn", async () => {
		const t = await thread();
		await put(t, "not due", { dueAt: new Date(NOW.getTime() + 60_000) });
		await put(t, "ready");
		await put(t, "first cut-in", { sender: agent, how: "interrupt" });
		await put(t, "second cut-in", { sender: otherAgent, how: "interrupt" });

		const went: unknown[] = [];
		for (const turnSeq of [1, 2, 3]) went.push((await claim(t, { jobId: `job-${turnSeq}`, turnSeq }))?.text);

		expect(went).toEqual(["first cut-in", "ready", "second cut-in"]);
	});

	it.each([
		{ name: "held with the rest", stop: false },
		{ name: "let past its own thread's Stop", stop: true },
	])("names the person who presses Send now on an agent's cut-in $name", async ({ stop }) => {
		const t = await thread();
		if (stop) await queue.pause(t, agent, "stop");
		const item = await put(t, "urgent", { sender: agent, how: "interrupt" });
		const before = await nowBy(item.id);

		expect(await queue.sendNow(t, item.id, person)).toBe(true);

		expect([before, await nowBy(item.id)]).toEqual([agent, person]);
	});
});

describe("new text for a message PrismaLens wrote", () => {
	it("changes a pull request's waiting message and nothing about who sent it, or that nobody edited it", async () => {
		const t = await thread();
		const parts = [{ text: "two events", origin: { kind: "pr" as const } }];
		const item = await put(t, "two events", { sender: { kind: "pr", id: "w-1" }, extras: { parts, waitForRun: true } });

		expect(await queue.rewrite(t, item.id, "one event")).toBe(true);

		const { text, extras, editedAt, senderKind } = await row(item.id);
		expect({ text, extras: JSON.parse(extras ?? "{}"), editedAt, senderKind }).toEqual({
			text: "one event",
			extras: { waitForRun: true },
			editedAt: null,
			senderKind: "pr",
		});
	});

	it("leaves the words a person gave it, and the ones they are writing", async () => {
		const t = await thread();
		const saved = await put(t, "one event", { sender: { kind: "pr", id: "w-3" } });
		const open = await put(t, "one event", { sender: { kind: "pr", id: "w-4" } });
		await queue.saveEdit(t, saved.id, null, { text: "only the first" });
		await queue.openEdit(t, open.id, null);

		expect([await queue.rewrite(t, saved.id, "two events"), await queue.rewrite(t, open.id, "two events")]).toEqual([false, false]);

		expect([(await row(saved.id)).text, (await row(open.id)).text]).toEqual(["only the first", "one event"]);
	});

	it("is refused on a person's message, on another thread's and once the agent has it", async () => {
		const [t, other] = [await thread(), await thread()];
		const pr = await put(t, "events", { sender: { kind: "pr", id: "w-2" } });
		const mine = await put(t, "mine");

		expect([await queue.rewrite(t, mine.id, "x"), await queue.rewrite(other, pr.id, "x")]).toEqual([false, false]);
		await claim(t);
		expect(await queue.rewrite(t, pr.id, "x")).toBe(false);
		expect([(await row(pr.id)).text, (await row(mine.id)).text]).toEqual(["events", "mine"]);
	});
});
