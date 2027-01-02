// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SqlDriverAdapter } from "@prisma/driver-adapter-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readOnly, SqliteReadPool } from "./sqlite-read-pool.js";
import { SqliteWorkerAdapter } from "./sqlite-worker-adapter.js";

// Each test opens two worker connections on a new file.
vi.setConfig({ testTimeout: 20_000 });

let dir: string;
let writer: SqlDriverAdapter;
let pool: SqlDriverAdapter | undefined;
const options = () => ({ url: join(dir, "pool.db"), readonly: false, fileMustExist: false, timeout: 1000 });
const sql = (text: string) => ({ sql: text, args: [], argTypes: [] });

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "pl-read-pool-"));
	writer = await new SqliteWorkerAdapter(options()).connect();
	await writer.executeScript("PRAGMA journal_mode = WAL; CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (7)");
});
afterEach(async () => {
	await pool?.dispose();
	pool = undefined;
	await writer.dispose();
	rmSync(dir, { recursive: true, force: true });
});

/** A pool of one reader, and every connection it opened, first to last. */
async function poolOfOne() {
	const opened: SqlDriverAdapter[] = [];
	pool = await new SqliteReadPool(async () => {
		const reader = await readOnly(options())();
		opened.push(reader);
		return reader;
	}, 1).connect();
	return { pool, opened };
}

it("fails the read that finds its connection stopped, naming why, and serves the next on a new connection", async () => {
	const { pool, opened } = await poolOfOne();
	await opened[0]?.dispose();

	const first = pool.queryRaw(sql("SELECT a FROM t"));

	await expect(first).rejects.toThrow(/^The SQLite connection was closed because its worker stopped: exit code \d+$/);
	expect((await pool.queryRaw(sql("SELECT a FROM t"))).rows).toEqual([[7]]);
	expect(opened.length).toBe(2);
});

it("refuses a write, and the row stays as it was", async () => {
	const { pool } = await poolOfOne();

	const writing = pool.executeRaw(sql("UPDATE t SET a = 8"));

	await expect(writing).rejects.toThrow("attempt to write a readonly database");
	expect((await writer.queryRaw(sql("SELECT a FROM t"))).rows).toEqual([[7]]);
});

it("reads a transaction's statements on one state of the database while the writer commits between them", async () => {
	const { pool } = await poolOfOne();
	const reading = await pool.startTransaction();
	const before = (await reading.queryRaw(sql("SELECT a FROM t"))).rows;

	await writer.executeRaw(sql("UPDATE t SET a = 9"));
	const during = (await reading.queryRaw(sql("SELECT a FROM t"))).rows;
	// As Prisma ends a transaction: the statement, then the adapter's release.
	await reading.executeRaw(sql("COMMIT"));
	await reading.commit();

	expect([before, during]).toEqual([[[7]], [[7]]]);
	expect((await pool.queryRaw(sql("SELECT a FROM t"))).rows).toEqual([[9]]);
});
