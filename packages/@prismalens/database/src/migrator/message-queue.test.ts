// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../prisma/generated/client.js";
import { SqliteWorkerAdapter } from "../sqlite-worker-adapter.js";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const QUEUE = "20261225000000_message_queue";

let scratch: string;
let file: string;
const clients: PrismaClient[] = [];

beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "pl-queue-upgrade-"));
	file = join(scratch, "prismalens.db");
});
afterEach(async () => {
	for (const c of clients.splice(0)) await c.$disconnect();
	rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
});

function lineage(label: string, keep: (name: string) => boolean): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, label);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir);
	for (const name of readdirSync(source)) {
		if (name.includes(".") || !keep(name)) continue;
		cpSync(join(source, name), join(dir, name), { recursive: true });
	}
	return dir;
}

const migrate = (migrationsDir: string) => runMigrations({ databaseFile: file, migrationsDir });
const upgrade = () => migrate(lineage("upgraded", (n) => n <= QUEUE));

async function open(): Promise<PrismaClient> {
	const client = new PrismaClient({
		adapter: new SqliteWorkerAdapter({ url: `file:${file}`, readonly: false, fileMustExist: true, timeout: 5_000 }),
	});
	clients.push(client);
	return client;
}

/** An install as it was before the queue, with `seed`'s rows. */
async function before(seed: (db: PrismaClient) => Promise<void>): Promise<void> {
	await migrate(lineage("before", (n) => n < QUEUE));
	const db = await open();
	await seed(db);
	await db.$disconnect();
}

async function upgraded(seed: (db: PrismaClient) => Promise<void>): Promise<PrismaClient> {
	await before(seed);
	expect((await upgrade()).applied).toEqual([QUEUE]);
	return open();
}

const at = (second: number) => new Date(Date.UTC(2026, 2, 1, 12, 0, second));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const threads = (db: PrismaClient, rows: { id: string; status?: string; endReason?: string }[]) =>
	db.investigation.createMany({ data: rows.map((r) => ({ kind: "chat", status: "completed", title: "T", ...r })) });

const wake = (db: PrismaClient, n: number, thread: string, kind: string, second: number, reason: string, payload: unknown = {}) =>
	db.threadWake.createMany({
		data: [{ id: id(n), investigationId: thread, kind, at: at(second), createdAt: at(second), reason, payload: typeof payload === "string" ? payload : JSON.stringify(payload) }],
	});

const message = (db: PrismaClient, n: number, to: string, second: number, text: string, type = "message") =>
	db.threadMessage.createMany({
		data: [{ id: id(n), rootId: to, fromId: "sender", toId: to, type, text, state: "queued", requestId: `r${n}`, createdAt: at(second) }],
	});

const job = (db: PrismaClient, thread: string, status: string, payload: unknown) =>
	db.job.createMany({ data: [{ investigationId: thread, status, payload: typeof payload === "string" ? payload : JSON.stringify(payload) }] });

async function lines(db: PrismaClient, thread: string, bodies: (Record<string, unknown> & { foldedBy?: string })[]) {
	await db.investigationEvent.createMany({
		data: bodies.map(({ foldedBy, ...body }, seq) => ({
			investigationId: thread,
			seq,
			branchId: "run",
			...(foldedBy ? { foldedBy } : {}),
			event: JSON.stringify({ runId: thread, branchId: "run", path: [], label: null, seq, ts: at(seq).toISOString(), ...body }),
		})),
	});
}

const person = { kind: "person" };
const queued = (messageId: string, text: string, over: Record<string, unknown> = {}) => ({ kind: "message_queued", messageId, text, origin: person, ...over });
const said = (messageId: string, text: string, delivered: boolean, over: Record<string, unknown> = {}) => ({
	kind: "operator_message",
	messageId,
	text,
	origin: person,
	mode: "queue",
	delivered,
	...over,
});

const items = (db: PrismaClient) => db.queueItem.findMany({ orderBy: { ordinal: "asc" } });
const itemTexts = async (db: PrismaClient) => (await items(db)).map((i) => i.text);

/** Three pending wakes and three queued thread messages, interleaved in time. */
async function mixed(db: PrismaClient) {
	await threads(db, [{ id: "t1" }, { id: "t2" }]);
	await wake(db, 1, "t1", "pr_status", 40, "status changed");
	await message(db, 2, "t1", 10, "from a thread");
	await wake(db, 3, "t1", "agent", 20, "wake me");
	// Same instant: the lower id goes first, though it is stored second.
	await message(db, 6, "t2", 30, "tie high");
	await message(db, 5, "t2", 30, "a notice", "notice");
	await wake(db, 7, "t2", "pr_watch", 0, "checks done");
}
const MIXED = ["checks done", "from a thread", "wake me", "a notice", "tie high", "status changed"];

describe("the message queue migration", () => {
	it("moves each pending wake and queued message into one waiting item, by time and then id", async () => {
		const db = await upgraded(mixed);

		expect((await items(db)).map((i) => [i.text, i.investigationId, i.state])).toEqual([
			["checks done", "t2", "waiting"],
			["from a thread", "t1", "waiting"],
			["wake me", "t1", "waiting"],
			["a notice", "t2", "waiting"],
			["tie high", "t2", "waiting"],
			["status changed", "t1", "waiting"],
		]);
		expect((await db.threadWake.findMany({ orderBy: { id: "asc" } })).map((w) => w.state)).toEqual(["queued", "queued", "queued"]);
		expect((await db.threadMessage.findMany({ orderBy: { id: "asc" } })).map((m) => m.state)).toEqual(["moved", "moved", "moved"]);
	});

	it("makes a cron wake with two jobs two items in the jobs' order, each with its job and occurrence", async () => {
		const jobs = [
			{ id: "cron-b", since: at(1), name: "second name", prompt: "run B" },
			{ id: "cron-a", since: at(2), name: "first name", prompt: "run A" },
		];
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "t1" }]);
			await db.cronJob.createMany({
				data: jobs.map((j) => ({ id: j.id, investigationId: "t1", name: j.name, schedule: "0 0 * * *", prompt: j.prompt, pendingSince: j.since })),
			});
			await wake(db, 1, "t1", "cron", 3, "run B\n\nrun A", {
				from: "cron",
				jobs: jobs.map((j) => ({ id: j.id, since: j.since.toISOString() })),
				units: 2,
				parts: jobs.map((j) => ({ origin: { kind: "schedule", id: j.id, name: j.name }, text: j.prompt })),
			});
		});

		const got = await items(db);
		const stored = new Map((await db.cronJob.findMany()).map((c) => [c.id, c.pendingSince]));

		expect(got.map((i) => [i.text, i.cronJobId])).toEqual([["run B", "cron-b"], ["run A", "cron-a"]]);
		expect(got[0]?.id).toBe(id(1));
		expect(got.map((i) => i.occurrence)).toEqual([stored.get("cron-b"), stored.get("cron-a")]);
		expect([stored.get("cron-b"), stored.get("cron-a")]).toEqual([at(1), at(2)]);
	});

	it("leaves limit and idle compaction wakes pending, and keeps a wake that waits for the next pause waiting for it", async () => {
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "t1" }]);
			await wake(db, 1, "t1", "limit", 1, "rate limit", { mode: "usage_limit" });
			await wake(db, 2, "t1", "idle_compact", 2, "idle compaction");
			await wake(db, 3, "t1", "pr_status", 3, "at the next pause", { resume: false });
		});

		const got = await items(db);
		expect(got.map((i) => i.text)).toEqual(["at the next pause"]);
		expect(JSON.parse(got[0]?.extras ?? "null")).toMatchObject({ waitForRun: true });
		expect((await db.threadWake.findMany({ orderBy: { id: "asc" } })).map((w) => w.state)).toEqual(["pending", "pending", "queued"]);
	});

	it("takes a live thread's queued line that only its transcript holds, as last edited, with its files, quotes and references", async () => {
		const attachments = [{ id: id(90), name: "a.log", mimeType: "text/plain", size: 3 }];
		const quotes = [{ text: "quoted words", messageId: id(91) }];
		const references = [{ kind: "file", id: "src/a.ts", label: "a.ts" }];
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "t1", status: "running" }]);
			await job(db, "t1", "running", { threadId: "t1" });
			await lines(db, "t1", [
				queued(id(1), "first words", { attachments, quotes, references }),
				{ kind: "message_edited", messageId: id(1), text: "middle words" },
				{ kind: "message_edited", messageId: id(1), text: "last words" },
				queued(id(2), "withdrawn one"),
				{ kind: "message_withdrawn", messageId: id(2) },
				queued(id(3), "delivered one"),
				said(id(3), "delivered one", true),
				queued(id(4), "folded one", { foldedBy: "rewind-1" }),
				queued(id(5), "carried one"),
				said(id(6), "the carrier", true, { delivers: [id(5)] }),
			]);
		});

		const got = await items(db);
		expect(got.map((i) => [i.text, i.investigationId, i.senderKind, i.state])).toEqual([["last words", "t1", "person", "waiting"]]);
		expect(JSON.parse(got[0]?.extras ?? "null")).toMatchObject({ attachments, quotes, references });
	});

	it.each([
		{ status: "pending", items: [] as string[], message: "delivered", wakeState: "done" },
		{ status: "running", items: [] as string[], message: "delivered", wakeState: "done" },
		{ status: "succeeded", items: ["by id", "by delivers", "a wake"], message: "moved", wakeState: "queued" },
	])("treats what a $status job carries as sent only while the job is not over", async ({ status, items: expected, message: state, wakeState }) => {
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "t1", status: "running" }]);
			await message(db, 1, "t1", 1, "by id");
			await message(db, 2, "t1", 2, "by delivers");
			await wake(db, 3, "t1", "agent", 3, "a wake");
			await job(db, "t1", status, { threadId: "t1", resume: { text: "x", mode: "queue", messageId: id(1), delivers: [id(2), id(3)] } });
		});

		expect(await itemTexts(db)).toEqual(expected);
		expect((await db.threadMessage.findMany()).map((m) => m.state)).toEqual([state, state]);
		expect((await db.threadWake.findMany()).map((w) => w.state)).toEqual([wakeState]);
	});

	it("keeps the lines a usage limit left unread, once each, and not PrismaLens's restart note", async () => {
		const restart = { restart: { stoppedAt: at(0).toISOString(), resumedAt: at(1).toISOString(), by: "boot" } };
		const db = await upgraded(async (db) => {
			await threads(db, [
				{ id: "limited", status: "failed", endReason: "limited" },
				{ id: "failed", status: "failed" },
			]);
			await wake(db, 9, "limited", "limit", 1, "rate limit", { mode: "usage_limit" });
			await lines(db, "limited", [
				queued(id(1), "unread"),
				said(id(1), "unread", false),
				said(id(2), "never queued", false),
				said(id(3), "restart note", false, { via: { harness: "claude-code", model: null, accessLevel: null, ...restart } }),
			]);
			await lines(db, "failed", [said(id(4), "failed for another reason", false)]);
		});

		expect((await items(db)).map((i) => [i.text, i.investigationId])).toEqual([
			["unread", "limited"],
			["never queued", "limited"],
		]);
	});

	it("sends each undelivered message an unread line names, not the line, and none already delivered", async () => {
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "limited", status: "failed", endReason: "limited" }]);
			await wake(db, 9, "limited", "limit", 1, "rate limit", { mode: "usage_limit" });
			await message(db, 1, "limited", 1, "named, still queued");
			await message(db, 2, "limited", 2, "named, claimed but never read");
			await message(db, 3, "limited", 3, "named, already read");
			await db.threadMessage.updateMany({ where: { id: { in: [id(2), id(3)] } }, data: { state: "delivered", deliveredAt: at(4) } });
			await lines(db, "limited", [
				said(id(3), "named, already read", true),
				queued(id(4), "named, only in the transcript"),
				said(id(5), "the line naming them", false, { delivers: [id(1), id(2), id(3), id(4)] }),
			]);
		});

		expect((await itemTexts(db)).sort()).toEqual([
			"named, claimed but never read",
			"named, only in the transcript",
			"named, still queued",
		]);
	});

	it("does not revive a line from before the agent's last delivered message, or a cancelled wake's line", async () => {
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "limited", status: "failed", endReason: "limited" }]);
			await wake(db, 9, "limited", "limit", 1, "rate limit", { mode: "usage_limit" });
			await wake(db, 8, "limited", "agent", 2, "cancelled wake");
			await db.threadWake.updateMany({ where: { id: id(8) }, data: { state: "cancelled", doneAt: at(3) } });
			await lines(db, "limited", [
				said(id(1), "from before", false),
				said(id(2), "the last delivered", true),
				said(id(8), "the cancelled wake's line", false),
				said(id(3), "still waiting", false),
			]);
		});

		expect(await itemTexts(db)).toEqual(["still waiting"]);
	});

	it("makes an item of a cron fire no pending or done wake carries, by time, and refuses a second for it", async () => {
		const fires = [
			{ id: "cron-orphan", since: at(5), prompt: "carried by no wake" },
			{ id: "cron-pending", since: at(15), prompt: "carried by a pending wake" },
			{ id: "cron-done", since: at(18), prompt: "carried by a done wake" },
			{ id: "cron-cancelled", since: at(25), prompt: "carried by a cancelled wake" },
		];
		const carrying = async (db: PrismaClient, n: number, second: number, jobId: string) => {
			const f = fires.find((x) => x.id === jobId) as (typeof fires)[number];
			await wake(db, n, "t1", "cron", second, f.prompt, {
				from: "cron",
				jobs: [{ id: f.id, since: f.since.toISOString() }],
				units: 1,
				parts: [{ origin: { kind: "schedule", id: f.id, name: f.id }, text: f.prompt }],
			});
		};
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "t1" }]);
			await db.cronJob.createMany({
				data: fires.map((f) => ({ id: f.id, investigationId: "t1", name: f.id, schedule: "0 0 * * *", prompt: f.prompt, pendingSince: f.since })),
			});
			await message(db, 1, "t1", 1, "first message");
			await message(db, 2, "t1", 10, "second message");
			await carrying(db, 3, 16, "cron-pending");
			await carrying(db, 4, 19, "cron-done");
			await carrying(db, 5, 26, "cron-cancelled");
			await db.threadWake.updateMany({ where: { id: id(4) }, data: { state: "done", doneAt: at(20) } });
			await db.threadWake.updateMany({ where: { id: id(5) }, data: { state: "cancelled", doneAt: at(27) } });
		});

		const got = await items(db);
		expect(got.map((i) => [i.text, i.cronJobId, i.occurrence])).toEqual([
			["first message", null, null],
			["carried by no wake", "cron-orphan", at(5)],
			["second message", null, null],
			["carried by a pending wake", "cron-pending", at(15)],
			["carried by a cancelled wake", "cron-cancelled", at(25)],
		]);

		const second = { id: id(70), investigationId: "t1", text: "again", senderKind: "schedule", cronJobId: "cron-orphan", occurrence: at(5) };
		await expect(db.queueItem.create({ data: second })).rejects.toMatchObject({ code: "P2002" });
		expect(await db.queueItem.count()).toBe(5);
	});

	it("finishes over broken JSON in a wake's or a job's payload", async () => {
		const db = await upgraded(async (db) => {
			await threads(db, [{ id: "t1" }, { id: "t2", status: "running" }]);
			await wake(db, 1, "t1", "agent", 1, "broken wake", "{not json");
			await wake(db, 2, "t1", "pr_watch", 2, "good wake");
			await job(db, "t2", "running", "{not json");
			await message(db, 3, "t2", 3, "to the broken job's thread");
		});

		// Whether the unreadable wake becomes an item is not asserted.
		expect((await itemTexts(db)).filter((t) => t !== "broken wake")).toEqual(["good wake", "to the broken job's thread"]);
	});

	it("leaves one row each after failing partway and starting again, and does nothing on the start after", async () => {
		await before(mixed);
		const broken = lineage("broken", (n) => n <= QUEUE);
		appendFileSync(join(broken, QUEUE, "migration.sql"), "\nSELECT * FROM pl_no_such_table;\n");
		await expect(migrate(broken)).rejects.toThrow("pl_no_such_table");

		expect((await upgrade()).applied).toEqual([QUEUE]);
		expect(await upgrade()).toMatchObject({ status: "up-to-date", applied: [] });

		expect(await itemTexts(await open())).toEqual(MIXED);
	});

	it("loses no thread, event or message", async () => {
		const count = async (db: PrismaClient) => [
			await db.investigation.count(),
			await db.investigationEvent.count(),
			await db.threadMessage.count(),
			await db.threadWake.count(),
		];
		const db = await upgraded(async (db) => {
			await mixed(db);
			await lines(db, "t1", [queued(id(20), "one"), said(id(21), "two", true)]);
			expect(await count(db)).toEqual([2, 2, 3, 3]);
		});

		expect(await count(db)).toEqual([2, 2, 3, 3]);
	});
});
