// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SqlDriverAdapter } from "@prisma/driver-adapter-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	observeSqliteCalls,
	SqliteWorkerAdapter,
	type SqliteCallDetail,
} from "./sqlite-worker-adapter.js";

interface Call {
	kind: string;
	waitedMs: number;
	ahead: number;
	detail: SqliteCallDetail;
}

let dir: string;
let calls: Call[];
let adapter: SqlDriverAdapter | undefined;
let unobserve: () => void;

const select = (sql: string) => ({
	sql,
	args: [],
	argTypes: [],
});

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pl-sqlite-observer-"));
	calls = [];
	unobserve = observeSqliteCalls((kind, waitedMs, ahead, detail) =>
		calls.push({ kind, waitedMs, ahead, detail }),
	);
});

afterEach(async () => {
	unobserve();
	await adapter?.dispose();
	adapter = undefined;
	rmSync(dir, { recursive: true, force: true });
});

async function open(): Promise<SqlDriverAdapter> {
	adapter = await new SqliteWorkerAdapter({
		url: join(dir, "observer.db"),
		readonly: false,
		fileMustExist: false,
		timeout: 1000,
	}).connect();
	return adapter;
}

describe("observeSqliteCalls", () => {
	it("reports one call per worker round trip, named by its kind, with nothing ahead of a lone call", async () => {
		const db = await open();
		await db.queryRaw(select("SELECT 1"));
		await db.executeRaw(select("CREATE TABLE t (a INTEGER)"));
		await db.executeScript("INSERT INTO t VALUES (1)");
		await db.dispose();
		adapter = undefined;

		expect(calls.map((c) => [c.kind, c.ahead])).toEqual([
			["connect", 0],
			["queryRaw", 0],
			["executeRaw", 0],
			["executeScript", 0],
			["dispose", 0],
		]);
		expect(calls.every((c) => c.waitedMs > 0)).toBe(true);
	});

	it("reports each transaction step as its own round trip", async () => {
		const db = await open();
		const tx = await db.startTransaction();
		await tx.queryRaw(select("SELECT 1"));
		await tx.commit();

		expect(calls.map((c) => c.kind)).toEqual([
			"connect",
			"startTransaction",
			"queryRaw",
			"commit",
		]);
	});

	it("still reports a call the worker rejects", async () => {
		const db = await open();
		calls.length = 0;
		await expect(db.queryRaw(select("SELEKT nonsense"))).rejects.toMatchObject({
			name: "DriverAdapterError",
			message: 'near "SELEKT": syntax error',
			cause: {
				kind: "sqlite",
				extendedCode: 1,
				originalCode: "SQLITE_ERROR",
				originalMessage: 'near "SELEKT": syntax error',
			},
		});

		expect(calls.map((c) => [c.kind, c.ahead])).toEqual([["queryRaw", 0]]);
		expect(calls[0]?.waitedMs).toBeGreaterThan(0);
	});

	it("counts the call already pending as one ahead of the second of two concurrent calls", async () => {
		const db = await open();
		calls.length = 0;
		await Promise.all([
			db.queryRaw(select("SELECT 1")),
			db.queryRaw(select("SELECT 2")),
		]);

		expect(calls.map((c) => [c.kind, c.ahead])).toEqual([
			["queryRaw", 0],
			["queryRaw", 1],
		]);
	});

	it("reports a statement's own run time, within the time the call took, and its SQL", async () => {
		const db = await open();
		calls.length = 0;
		await db.queryRaw(select("SELECT 42 AS answer"));

		const [call] = calls;
		expect(calls).toHaveLength(1);
		expect(call?.detail.sql).toBe("SELECT 42 AS answer");
		expect(typeof call?.detail.ranMs).toBe("number");
		expect(call?.detail.ranMs).toBeGreaterThanOrEqual(0);
		expect(call?.detail.ranMs).toBeLessThanOrEqual(call?.waitedMs ?? -1);
	});

	it("reports the run time of a statement that overflows after doing work and preserves its error", async () => {
		const db = await open();
		calls.length = 0;
		const sql =
			"WITH RECURSIVE c(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM c WHERE n < 1000000) " +
			"SELECT sum(CASE WHEN n = 1000000 THEN 9223372036854775807 ELSE n END) FROM c";

		await expect(db.queryRaw(select(sql))).rejects.toMatchObject({
			name: "DriverAdapterError",
			message: "integer overflow",
			cause: { originalMessage: "integer overflow" },
		});

		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call?.kind).toBe("queryRaw");
		expect(call?.detail.sql).toBe(sql);
		expect(typeof call?.detail.ranMs).toBe("number");
		expect(call?.detail.ranMs).toBeGreaterThanOrEqual(10);
	});

	it("reports on commit how long the transaction held the connection, its statement count and its first SQL", async () => {
		const db = await open();
		const tx = await db.startTransaction();
		calls.length = 0;
		await tx.queryRaw(select("SELECT 1 AS first"));
		await new Promise((r) => setTimeout(r, 200));
		await tx.queryRaw(select("SELECT 2 AS second"));
		await tx.commit();

		const commit = calls.find((c) => c.kind === "commit");
		expect(commit?.detail.heldMs).toBeGreaterThanOrEqual(180);
		expect(commit?.detail.statements).toBe(2);
		expect(commit?.detail.firstSql).toBe("SELECT 1 AS first");
	});

	it("reports the same fields on rollback", async () => {
		const db = await open();
		const tx = await db.startTransaction();
		calls.length = 0;
		await tx.queryRaw(select("SELECT 1 AS first"));
		await new Promise((r) => setTimeout(r, 200));
		await tx.queryRaw(select("SELECT 2 AS second"));
		await tx.rollback();

		const rollback = calls.find((c) => c.kind === "rollback");
		expect(rollback?.detail.heldMs).toBeGreaterThanOrEqual(180);
		expect(rollback?.detail.statements).toBe(2);
		expect(rollback?.detail.firstSql).toBe("SELECT 1 AS first");
	});

	it("delivers a call to every observer, and stops delivering to one that unsubscribed", async () => {
		const db = await open();
		const second: string[] = [];
		const stopSecond = observeSqliteCalls((kind) => second.push(kind));
		calls.length = 0;
		await db.queryRaw(select("SELECT 1"));
		stopSecond();
		await db.queryRaw(select("SELECT 2"));

		expect(calls.map((c) => c.kind)).toEqual(["queryRaw", "queryRaw"]);
		expect(second).toEqual(["queryRaw"]);
	});
});

describe("the connection a transaction holds", () => {
	const count = async (db: Pick<SqlDriverAdapter, "queryRaw">) =>
		(await db.queryRaw(select("SELECT count(*) FROM t"))).rows[0]?.[0];

	it("keeps an unrelated statement and a second transaction waiting, in the order they came", async () => {
		const db = await open();
		await db.executeRaw(select("CREATE TABLE t (a INTEGER)"));
		const tx = await db.startTransaction();
		const order: string[] = [];
		const outside = count(db).then((n) => order.push(`outside saw ${n}`));
		const second = db.startTransaction().then(async (next) => {
			order.push("second began");
			await next.executeRaw(select("ROLLBACK"));
			await next.rollback();
		});
		await tx.executeRaw(select("INSERT INTO t VALUES (1)"));
		order.push(`inside saw ${await count(tx)}`);
		await tx.executeRaw(select("COMMIT"));
		await tx.commit();
		await Promise.all([outside, second]);

		expect(order).toEqual(["inside saw 1", "outside saw 1", "second began"]);
	});

	it("keeps a close waiting until the transaction has ended", async () => {
		const db = await open();
		const tx = await db.startTransaction();
		const order: string[] = [];
		const closed = db.dispose().then(() => order.push("closed"));
		adapter = undefined;
		await tx.queryRaw(select("SELECT 1"));
		order.push("queried");
		await tx.executeRaw(select("COMMIT"));
		await tx.commit();
		await closed;

		expect(order).toEqual(["queried", "closed"]);
	});

	it("is free again after a transaction that could not begin", async () => {
		const db = await open();
		await expect(db.startTransaction("READ COMMITTED")).rejects.toMatchObject({
			cause: { kind: "InvalidIsolationLevel", level: "READ COMMITTED" },
		});

		expect((await db.queryRaw(select("SELECT 7"))).rows).toEqual([[7]]);
	});

	it("goes to one waiter only when a transaction is ended twice", async () => {
		const db = await open();
		const tx = await db.startTransaction();
		await tx.executeRaw(select("ROLLBACK"));
		const ends = await Promise.allSettled([tx.rollback(), tx.rollback()]);
		expect(ends.map((e) => e.status)).toEqual(["fulfilled", "rejected"]);

		const next = await db.startTransaction();
		let outside = "waiting";
		const read = db.queryRaw(select("SELECT 1")).then(() => {
			outside = "ran";
		});
		await next.queryRaw(select("SELECT 1"));
		expect(outside).toBe("waiting");
		await next.executeRaw(select("ROLLBACK"));
		await next.rollback();
		await read;
	});
});
