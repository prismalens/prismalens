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
} from "./sqlite-worker-adapter.js";

interface Call {
	kind: string;
	waitedMs: number;
	ahead: number;
}

let dir: string;
let calls: Call[];
let adapter: SqlDriverAdapter | undefined;

const select = (sql: string) => ({
	sql,
	args: [],
	argTypes: [],
});

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pl-sqlite-observer-"));
	calls = [];
	observeSqliteCalls((kind, waitedMs, ahead) =>
		calls.push({ kind, waitedMs, ahead }),
	);
});

afterEach(async () => {
	observeSqliteCalls(undefined);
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
		await expect(db.queryRaw(select("SELEKT nonsense"))).rejects.toThrow();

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
});
