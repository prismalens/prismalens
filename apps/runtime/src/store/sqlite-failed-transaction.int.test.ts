// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Prisma, PrismaClient } from "./generated/client.js";
import { SqliteWorkerAdapter } from "./sqlite-worker-adapter.js";

// The production worker, with a preload that can fail a statement of its connection.
vi.mock(import("node:worker_threads"), async (original) => {
	const actual = await original();
	const faults = new URL("./__fixtures__/sqlite-faults.mjs", import.meta.url);
	class Worker extends actual.Worker {
		constructor(
			file: string | URL,
			options?: ConstructorParameters<typeof actual.Worker>[1],
		) {
			super(file, { ...options, execArgv: ["--import", faults.href] });
		}
	}
	return { ...actual, Worker };
});

let dir: string;
let prisma: PrismaClient;
/** An independent connection: only committed rows are visible to it. */
let outside: Database.Database;

const client = () =>
	new PrismaClient({
		adapter: new SqliteWorkerAdapter({
			url: `file:${join(dir, "test.db")}`,
			readonly: false,
			fileMustExist: false,
			timeout: 1_000,
		}),
	});
const committed = () =>
	outside.prepare("SELECT id FROM writes ORDER BY id").pluck().all();
const fail = (...statements: string[]) =>
	writeFileSync(join(dir, "faults"), statements.join("\n"));
const faultsLeft = () => readFileSync(join(dir, "faults"), "utf8");

type Db = Pick<Prisma.TransactionClient, "$executeRaw">;
const write = (db: Db, id: number) =>
	db.$executeRaw`INSERT INTO writes VALUES (${id})`.then((n) => n);
/** A deferred foreign key: the statement passes, and SQLite refuses the COMMIT, leaving the transaction open. */
const orphan = (db: Db) => db.$executeRaw`INSERT INTO children VALUES (404)`;

/** Runs `body` in a transaction with a write, a transaction and a read already waiting behind it. */
async function withQueue(body: (tx: Db) => Promise<unknown>) {
	let queued: Promise<unknown>[] = [];
	const failed = prisma.$transaction(async (tx) => {
		await write(tx, 1);
		queued = [
			write(prisma, 2),
			prisma.$transaction((next) => write(next, 3)),
			prisma.$queryRaw`SELECT id FROM writes`.then((rows) => rows),
		];
		// Observed at once, so none counts as an unhandled rejection before it is read below.
		for (const call of queued) call.catch(() => {});
		await body(tx);
	});
	const [transaction] = await Promise.allSettled([failed]);
	return { transaction, queued: await Promise.allSettled(queued) };
}
const messages = (results: PromiseSettledResult<unknown>[]) =>
	results.map((r) =>
		r.status === "rejected" ? String(r.reason.message) : "succeeded",
	);

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "pl-sqlite-failed-tx-"));
	prisma = client();
	await prisma.$executeRaw`CREATE TABLE writes (id INTEGER PRIMARY KEY)`;
	await prisma.$executeRaw`CREATE TABLE children (parent INTEGER REFERENCES writes (id) DEFERRABLE INITIALLY DEFERRED)`;
	outside = new Database(join(dir, "test.db"), { timeout: 0 });
});
afterEach(async () => {
	outside.close();
	await prisma.$disconnect();
	rmSync(dir, { recursive: true, force: true });
});

describe("a transaction whose end fails", () => {
	it("is undone when SQLite refuses its COMMIT, and the queued and later writes are committed", async () => {
		const { transaction, queued } = await withQueue(orphan);

		expect(messages([transaction])).toEqual([
			expect.stringContaining("ForeignKeyConstraintViolation"),
		]);
		expect(messages(queued)).toEqual(["succeeded", "succeeded", "succeeded"]);
		expect(committed()).toEqual([2, 3]);
		await write(prisma, 4);
		await prisma.$transaction((tx) => write(tx, 5));
		expect(committed()).toEqual([2, 3, 4, 5]);
	});

	it("is undone when its ROLLBACK fails once, keeping its own error, and the queued and later writes are committed", async () => {
		const { transaction, queued } = await withQueue(async () => {
			fail("ROLLBACK");
			throw new Error("given up");
		});

		expect(faultsLeft()).toBe("");
		expect(messages([transaction])).toEqual(["given up"]);
		expect(messages(queued)).toEqual(["succeeded", "succeeded", "succeeded"]);
		await write(prisma, 4);
		expect(committed()).toEqual([2, 3, 4]);
	});

	it("leaves the connection usable when SQLite had already rolled it back, keeping its own error", async () => {
		await write(prisma, 9);
		const { transaction, queued } = await withQueue(
			(tx) => tx.$executeRaw`INSERT OR ROLLBACK INTO writes VALUES (9)`,
		);

		expect(messages([transaction])).toEqual([
			expect.stringContaining("UNIQUE constraint failed: writes.id"),
		]);
		expect(messages(queued)).toEqual(["succeeded", "succeeded", "succeeded"]);
		await write(prisma, 4);
		expect(committed()).toEqual([2, 3, 4, 9]);
	});
});

describe("a transaction SQLite rolled back while its callback goes on", () => {
	const ENDED =
		"SQLite ended the transaction when a statement failed: UNIQUE constraint failed: writes.id";
	/** Its error is caught by the callback, as code that tolerates a duplicate does. */
	const rolledBack = (tx: Db) =>
		tx.$executeRaw`INSERT OR ROLLBACK INTO writes VALUES (9)`.then(
			() => "succeeded",
			(error: Error) => error.message,
		);

	it.each([
		{ name: "returns", end: () => {}, error: ENDED },
		{
			name: "throws",
			end: () => {
				throw new Error("given up");
			},
			error: "given up",
		},
	])("refuses its later writes and commits none of them when the callback $name, then serves the queued and later writes", async ({
		end,
		error,
	}) => {
		await write(prisma, 9);
		let caught = "";
		let later: PromiseSettledResult<unknown>[] = [];
		let during: unknown[] = [];
		const { transaction, queued } = await withQueue(async (tx) => {
			caught = await rolledBack(tx);
			later = [
				...(await Promise.allSettled([write(tx, 10)])),
				...(await Promise.allSettled([write(tx, 11)])),
			];
			during = committed();
			end();
		});

		expect(caught).toContain("UNIQUE constraint failed: writes.id");
		expect(during).toEqual([9]);
		const refused = expect.stringContaining(ENDED);
		expect(messages(later)).toEqual([refused, refused]);
		expect(messages([transaction])).toEqual([expect.stringContaining(error)]);
		expect(messages(queued)).toEqual(["succeeded", "succeeded", "succeeded"]);
		await write(prisma, 4);
		await prisma.$transaction((tx) => write(tx, 5));
		expect(committed()).toEqual([2, 3, 4, 5, 9]);
	});

	it("refuses a savepoint, which would begin and commit a transaction of its own", async () => {
		await write(prisma, 9);
		const db = await new SqliteWorkerAdapter({
			url: join(dir, "test.db"),
			readonly: false,
			fileMustExist: true,
			timeout: 1_000,
		}).connect();
		const sql = (text: string) => ({ sql: text, args: [], argTypes: [] });
		try {
			const tx = await db.startTransaction();
			const steps = [
				() => tx.executeRaw(sql("INSERT OR ROLLBACK INTO writes VALUES (9)")),
				() => tx.createSavepoint?.("nested"),
				() => tx.executeRaw(sql("INSERT INTO writes VALUES (10)")),
				() => tx.releaseSavepoint?.("nested"),
			];
			const results: PromiseSettledResult<unknown>[] = [];
			for (const step of steps)
				results.push(...(await Promise.allSettled([step()])));
			await tx.rollback();
			expect(committed()).toEqual([9]);
			expect(messages(results)).toEqual([
				"UniqueConstraintViolation",
				ENDED,
				ENDED,
				ENDED,
			]);
			await db.executeRaw(sql("INSERT INTO writes VALUES (4)"));
			expect(committed()).toEqual([4, 9]);
		} finally {
			await db.dispose();
		}
	});

	it("keeps a transaction going after a caught error that SQLite did not roll back for", async () => {
		await write(prisma, 9);
		await prisma.$transaction(async (tx) => {
			await write(tx, 1);
			await expect(write(tx, 9)).rejects.toThrow(
				"UNIQUE constraint failed: writes.id",
			);
			await write(tx, 10);
			expect(committed()).toEqual([9]);
		});
		expect(committed()).toEqual([1, 9, 10]);
	});
});

describe("a transaction that cannot be ended", () => {
	const REFUSED =
		"The SQLite connection was closed because a transaction could not be ended";

	it.each([
		{
			name: "after a refused COMMIT",
			end: async (tx: Db) => {
				await orphan(tx);
				fail("ROLLBACK");
			},
			error: "ForeignKeyConstraintViolation",
		},
		{
			name: "after a failed ROLLBACK",
			end: async () => {
				fail("ROLLBACK", "ROLLBACK");
				throw new Error("given up");
			},
			error: "given up",
		},
	])("refuses every queued and later call $name, keeps the first error, and works after a reconnect", async ({
		end,
		error,
	}) => {
		const { transaction, queued } = await withQueue(end);

		expect(faultsLeft()).toBe("");
		expect(messages([transaction])).toEqual([expect.stringContaining(error)]);
		const refused = expect.stringContaining(REFUSED);
		expect(messages(queued)).toEqual([refused, refused, refused]);
		await expect(write(prisma, 4)).rejects.toThrow(REFUSED);
		expect(committed()).toEqual([]);
		// The abandoned transaction no longer holds the write lock.
		outside.exec("INSERT INTO writes VALUES (6)");

		await prisma.$disconnect();
		await write(prisma, 7);
		expect(committed()).toEqual([6, 7]);
	});

	it("stays refused until a restart: a fresh client commits while the lost one goes on refusing", async () => {
		await withQueue(async () => {
			fail("ROLLBACK", "ROLLBACK");
			throw new Error("given up");
		});
		expect(faultsLeft()).toBe("");
		await expect(write(prisma, 4)).rejects.toThrow(REFUSED);

		const fresh = client();
		try {
			await write(fresh, 5);
			await fresh.$transaction((tx) => write(tx, 6));
			expect(committed()).toEqual([5, 6]);
			await expect(write(prisma, 7)).rejects.toThrow(REFUSED);
			await expect(
				prisma.$transaction((tx) => write(tx, 8)),
			).rejects.toThrow(REFUSED);
			expect(committed()).toEqual([5, 6]);
		} finally {
			await fresh.$disconnect();
		}
	});

	it("reports the statement that failed first to a caller that ends it itself", async () => {
		const db = await new SqliteWorkerAdapter({
			url: join(dir, "test.db"),
			readonly: false,
			fileMustExist: true,
			timeout: 1_000,
		}).connect();
		try {
			const tx = await db.startTransaction();
			fail("ROLLBACK", "ROLLBACK");
			const rollback = { sql: "ROLLBACK", args: [], argTypes: [] };
			const first = "ROLLBACK failed with 1 to go";
			await expect(tx.executeRaw(rollback)).rejects.toThrow(first);
			await expect(tx.rollback()).rejects.toThrow(first);
			await expect(db.executeScript("SELECT 1")).rejects.toThrow(
				`${REFUSED}: ${first}`,
			);
		} finally {
			await db.dispose();
		}
	});
});
