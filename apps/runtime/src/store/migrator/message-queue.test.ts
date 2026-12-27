// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../generated/client.js";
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
	db.thread.createMany({ data: rows.map((r) => ({ status: "completed", title: "T", ...r })) });

const wake = (db: PrismaClient, n: number, thread: string, kind: string, second: number, reason: string, payload: unknown = {}) =>
	db.threadWake.createMany({
		data: [{ id: id(n), threadId: thread, kind, at: at(second), createdAt: at(second), reason, payload: typeof payload === "string" ? payload : JSON.stringify(payload) }],
	});

const message = (db: PrismaClient, n: number, to: string, second: number, text: string, type = "message") =>
	db.threadMessage.createMany({
		data: [{ id: id(n), rootId: to, fromId: "sender", toId: to, type, text, state: "queued", requestId: `r${n}`, createdAt: at(second) }],
	});

/** Three pending wakes and three queued thread messages. */
async function mixed(db: PrismaClient) {
	await threads(db, [{ id: "t1" }, { id: "t2" }]);
	await wake(db, 1, "t1", "pr_status", 40, "status changed");
	await message(db, 2, "t1", 10, "from a thread");
	await wake(db, 3, "t1", "agent", 20, "wake me");
	await message(db, 6, "t2", 30, "tie high");
	await message(db, 5, "t2", 30, "a notice", "notice");
	await wake(db, 7, "t2", "pr_watch", 0, "checks done");
}

const rows = async (db: PrismaClient) => ({
	// Only this migration's columns: the client also knows columns that later ones add.
	threads: await db.thread.findMany({ orderBy: { id: "asc" }, select: { id: true, pausedAt: true, pausedBy: true, pausedCause: true } }),
	wakes: await db.threadWake.findMany({ orderBy: { id: "asc" } }),
	messages: await db.threadMessage.findMany({ orderBy: { id: "asc" }, select: { id: true, state: true, text: true } }),
	items: await db.queueItem.findMany({ select: { id: true } }),
});

/** What was stored before the migration, in the columns both schemas have. */
const kept = async (db: PrismaClient) => ({
	threads: await db.thread.findMany({ orderBy: { id: "asc" }, select: { id: true, status: true, title: true } }),
	wakes: await db.threadWake.findMany({ orderBy: { id: "asc" } }),
	messages: await db.threadMessage.findMany({
		orderBy: { id: "asc" },
		select: { id: true, rootId: true, fromId: true, toId: true, type: true, text: true, state: true, requestId: true, createdAt: true },
	}),
});

/** What was stored before the migration, in the columns both schemas have. */
const kept = async (db: PrismaClient) => ({
	threads: await db.thread.findMany({ orderBy: { id: "asc" }, select: { id: true, kind: true, status: true, title: true } }),
	wakes: await db.threadWake.findMany({ orderBy: { id: "asc" } }),
	messages: await db.threadMessage.findMany({
		orderBy: { id: "asc" },
		select: { id: true, rootId: true, fromId: true, toId: true, type: true, text: true, state: true, requestId: true, createdAt: true },
	}),
});

describe("the message queue migration", () => {
	it("leaves waiting wakes and queued messages as they are, moves none into the queue and pauses no thread", async () => {
		const db = await upgraded(mixed);

		const after = await rows(db);
		expect(after.items).toEqual([]);
		expect(after.threads.map((t) => [t.id, t.pausedAt, t.pausedBy, t.pausedCause])).toEqual([
			["t1", null, null, null],
			["t2", null, null, null],
		]);
		expect(after.wakes.map((w) => [w.id, w.kind, w.state, w.reason])).toEqual([
			[id(1), "pr_status", "pending", "status changed"],
			[id(3), "agent", "pending", "wake me"],
			[id(7), "pr_watch", "pending", "checks done"],
		]);
		expect(after.messages.map((m) => [m.id, m.state, m.text])).toEqual([
			[id(2), "queued", "from a thread"],
			[id(5), "queued", "a notice"],
			[id(6), "queued", "tie high"],
		]);
	});

	it("changes nothing after failing partway and starting again, and does nothing on the start after", async () => {
		let stored: Awaited<ReturnType<typeof kept>> | undefined;
		await before(async (db) => {
			await mixed(db);
			stored = await kept(db);
		});
		const broken = lineage("broken", (n) => n <= QUEUE);
		appendFileSync(join(broken, QUEUE, "migration.sql"), "\nSELECT * FROM pl_no_such_table;\n");
		await expect(migrate(broken)).rejects.toThrow("pl_no_such_table");

		expect((await upgrade()).applied).toEqual([QUEUE]);
		expect(await upgrade()).toMatchObject({ status: "up-to-date", applied: [] });

		const db = await open();
		expect((stored?.threads.length ?? 0) + (stored?.wakes.length ?? 0) + (stored?.messages.length ?? 0)).toBe(8);
		expect(await kept(db)).toEqual(stored);
		expect((await rows(db)).items).toEqual([]);
	});
});
