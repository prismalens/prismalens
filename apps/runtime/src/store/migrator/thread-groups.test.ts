// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const NEW_THREAD_COLUMNS = ["groupId", "listPosition", "pinPosition", "placeActionId", "settleActionId"];

let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "thread-groups-"));
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

async function migrateSeeded(): Promise<string> {
	const file = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile: file, migrationsDir: resolveMigrationsDir() });
	const db = new Database(file);
	db.pragma("foreign_keys = ON");
	db.exec(`
		INSERT INTO threads (id, title, updatedAt, createdAt, pinnedAt, lastActivityAt) VALUES ('t1', 'Pinned', 1111, 1000, 2000, 1500);
		INSERT INTO threads (id, parentId, title, updatedAt, createdAt, settledAt, teardownAt, lastActivityAt) VALUES ('t2', 't1', 'Settled child', 2222, 1000, 3000, 4000, 1600);
		INSERT INTO jobs (id, threadId, payload, updatedAt) VALUES ('j1', 't1', '{}', 5);
		INSERT INTO thread_events (id, threadId, seq, branchId, event) VALUES ('e1', 't1', 1, 'main', '{"kind":"operator_message"}');
		INSERT INTO pull_requests (id, threadId, host, repo, url, number, source, updatedAt) VALUES ('pr1', 't2', 'github', 'org/repo', 'https://x/pull/1', 1, 'user', 7);
		INSERT INTO turn_inputs (id, threadId, seq, attempt, parts, chars) VALUES ('ti1', 't1', 1, 0, '[]', 0);
		INSERT INTO attachments (id, threadId, name, mimeType, size, sha256) VALUES ('a1', 't1', 'f.txt', 'text/plain', 1, 'h');
	`);
	expect(db.prepare("SELECT ordinal FROM thread_events").pluck().all()).toEqual([1]);
	db.close();
	return file;
}

const open = (file: string) => {
	const db = new Database(file);
	db.pragma("foreign_keys = ON");
	return db;
};

describe("thread groups on a fresh database", () => {
	it("defaults thread group and position fields to null", async () => {
		const db = open(await migrateSeeded());
		const columns = db.prepare("SELECT name FROM pragma_table_info('threads')").pluck().all() as string[];
		expect(NEW_THREAD_COLUMNS.filter((c) => columns.includes(c))).toEqual(NEW_THREAD_COLUMNS);
		expect(db.prepare(`SELECT id, ${NEW_THREAD_COLUMNS.join(", ")} FROM threads ORDER BY id`).all()).toEqual(
			["t1", "t2"].map((id) => ({ id, groupId: null, listPosition: null, pinPosition: null, placeActionId: null, settleActionId: null })),
		);
		db.close();
	});

	it("creates an empty thread_groups table with exactly its nine columns", async () => {
		const db = open(await migrateSeeded());
		const columns = db.prepare("SELECT name FROM pragma_table_info('thread_groups')").pluck().all() as string[];
		expect(columns.slice().sort()).toEqual(
			["id", "name", "color", "icon", "position", "parentGroupId", "placeActionId", "createdAt", "updatedAt"].sort(),
		);
		expect(db.prepare("SELECT count(*) FROM thread_groups").pluck().get()).toBe(0);
		db.close();
	});

	it("with foreign keys on, deleting a group nulls groupId on its threads and parentGroupId on its nested groups and deletes neither", async () => {
		const db = open(await migrateSeeded());
		db.exec(`
			INSERT INTO thread_groups (id, name, position, updatedAt) VALUES ('g1', 'Outer', 1, 1);
			INSERT INTO thread_groups (id, name, position, parentGroupId, updatedAt) VALUES ('g2', 'Inner', 2, 'g1', 1);
			UPDATE threads SET groupId = 'g1' WHERE id = 't1';
			UPDATE threads SET groupId = 'g2' WHERE id = 't2';
		`);
		db.exec("DELETE FROM thread_groups WHERE id = 'g1'");
		expect(db.prepare("SELECT id, parentGroupId FROM thread_groups").all()).toEqual([{ id: "g2", parentGroupId: null }]);
		expect(db.prepare("SELECT id, groupId FROM threads ORDER BY id").all()).toEqual([
			{ id: "t1", groupId: null },
			{ id: "t2", groupId: "g2" },
		]);
		db.exec("DELETE FROM thread_groups WHERE id = 'g2'");
		expect(db.prepare("SELECT id, groupId FROM threads ORDER BY id").all()).toEqual([
			{ id: "t1", groupId: null },
			{ id: "t2", groupId: null },
		]);
		db.close();
	});

	it("keeps a fraction such as 1.5 exactly in position, listPosition and pinPosition", async () => {
		const db = open(await migrateSeeded());
		db.exec(`
			INSERT INTO thread_groups (id, name, position, updatedAt) VALUES ('g1', 'Frac', 1.5, 1);
			UPDATE threads SET listPosition = 2.25, pinPosition = 0.1 WHERE id = 't1';
		`);
		expect(db.prepare("SELECT position, typeof(position) AS type FROM thread_groups").all()).toEqual([{ position: 1.5, type: "real" }]);
		expect(db.prepare("SELECT listPosition, pinPosition FROM threads WHERE id = 't1'").get()).toEqual({ listPosition: 2.25, pinPosition: 0.1 });
		db.close();
	});

	it("leaves foreign_key_check empty", async () => {
		const db = open(await migrateSeeded());
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		db.close();
	});
});
