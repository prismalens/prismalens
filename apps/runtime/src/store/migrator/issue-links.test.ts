// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const OLD_TABLES = ["threads", "pull_requests", "repositories"];
let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "issue-links-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Every migration before this one, or up to and with it. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const names = readdirSync(source).filter((n) => !n.includes("."));
	const own = names.find((n) => n.endsWith("_issue_links"));
	if (!own) throw new Error("no issue links migration");
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of names)
		if (name < own || (which === "through" && name === own))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

const rows = (db: Database.Database) =>
	Object.fromEntries(OLD_TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()]));

async function upgraded() {
	const databaseFile = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile, migrationsDir: lineage("before") });
	const old = new Database(databaseFile);
	old.exec(`
		INSERT INTO threads (id, title, updatedAt, createdAt) VALUES ('t1', 'One', 1111, 1000);
		INSERT INTO threads (id, title, updatedAt, createdAt) VALUES ('t2', 'Two', 2222, 1000);
		INSERT INTO pull_requests (id, threadId, host, repo, url, number, source, updatedAt) VALUES ('pr1', 't1', 'github', 'org/repo', 'https://x/pull/1', 1, 'user', 7);
	`);
	const before = rows(old);
	old.close();
	await runMigrations({ databaseFile, migrationsDir: lineage("through") });
	const db = new Database(databaseFile);
	db.pragma("foreign_keys = ON");
	const link = (id: string, thread: string) =>
		db
			.prepare("INSERT INTO issue_links (id, threadId, host, repo, url, number, source, updatedAt) VALUES (?, ?, 'github', 'org/repo', 'https://x/issues/1', 1, 'user', 1)")
			.run(id, thread);
	return { db, before, link };
}

describe("the issue links migration", () => {
	it("adds an empty table and leaves threads, pull requests and repositories as they were", async () => {
		const { db, before } = await upgraded();
		expect(rows(db)).toEqual(before);
		expect(db.prepare("SELECT count(*) FROM issue_links").pluck().get()).toBe(0);
		db.close();
	});

	it("holds one link per thread and address, state unknown until read, and drops a deleted thread's links only", async () => {
		const { db, link } = await upgraded();
		link("i1", "t1");
		link("i2", "t2");
		expect(() => link("i3", "t1")).toThrow(/UNIQUE constraint failed: issue_links.threadId, issue_links.url/);
		expect(db.prepare("SELECT state FROM issue_links WHERE id = 'i1'").pluck().get()).toBe("unknown");
		db.exec("DELETE FROM threads WHERE id = 't1'");
		expect(db.prepare("SELECT id FROM issue_links").pluck().all()).toEqual(["i2"]);
		db.close();
	});
});
