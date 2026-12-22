// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { completePendingRestore, stagedRestore, stageRestore } from "./restore.js";

let dir: string;
let live: string;
let backup: string;

/** A WAL database whose one row says who wrote it. */
function database(file: string, writer: string): Database.Database {
	const db = new Database(file);
	db.pragma("journal_mode = WAL");
	db.exec("CREATE TABLE t (writer TEXT)");
	db.prepare("INSERT INTO t VALUES (?)").run(writer);
	return db;
}

function writer(file: string): string {
	const db = new Database(file, { readonly: true });
	try {
		return db.prepare("SELECT writer FROM t").pluck().get() as string;
	} finally {
		db.close();
	}
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pl-restore-"));
	live = join(dir, "prismalens.db");
	backup = join(dir, "backup.db");
	database(backup, "old").close();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("refuses while another connection has the database open, and finishes once it closes", async () => {
	const holder = database(live, "new");
	await stageRestore(live, backup);
	await expect(completePendingRestore(live)).rejects.toThrow("database is locked");
	expect(holder.prepare("SELECT writer FROM t").pluck().get()).toBe("new");
	expect(existsSync(stagedRestore(live))).toBe(true);
	holder.close();
	expect(await completePendingRestore(live)).toBe(true);
	expect(writer(live)).toBe("old");
	expect(existsSync(stagedRestore(live))).toBe(false);
	expect(await completePendingRestore(live)).toBe(false);
}, 20_000);

it("a backup it can't copy stages nothing and leaves the database", async () => {
	database(live, "new").close();
	await expect(stageRestore(live, join(dir, "missing.db"))).rejects.toThrow("ENOENT");
	expect(readdirSync(dir).sort()).toEqual(["backup.db", "prismalens.db"]);
	expect(await completePendingRestore(live)).toBe(false);
	expect(writer(live)).toBe("new");
});

it("replaces a database SQLite can't read, with the files beside it", async () => {
	writeFileSync(live, "not a database ".repeat(100));
	for (const side of ["-wal", "-shm", "-journal"]) writeFileSync(`${live}${side}`, "stale");
	await stageRestore(live, backup);
	expect(await completePendingRestore(live)).toBe(true);
	expect(readdirSync(dir).sort()).toEqual(["backup.db", "prismalens.db"]);
	expect(writer(live)).toBe("old");
});

it("restores when no database is left to replace", async () => {
	await stageRestore(live, backup);
	expect(await completePendingRestore(live)).toBe(true);
	expect(readdirSync(dir).sort()).toEqual(["backup.db", "prismalens.db"]);
	expect(writer(live)).toBe("old");
});
