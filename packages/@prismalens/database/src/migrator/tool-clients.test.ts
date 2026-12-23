// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const ADDED = "20261224000000_tool_clients";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const CHILDREN = ["jobs", "attachments", "pull_requests", "turn_inputs", "thread_roots", "thread_events", "thread_wakes"];

let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "tool-clients-"));
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function lineage(upTo: string | null): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, upTo ? "before" : "all");
	mkdirSync(dir);
	for (const name of readdirSync(source)) {
		if ((upTo && name >= upTo) || name.includes(".")) continue;
		cpSync(join(source, name), join(dir, name), { recursive: true });
	}
	return dir;
}

async function migrateSeeded(): Promise<string> {
	const file = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile: file, migrationsDir: lineage(ADDED) });
	const db = new Database(file);
	db.pragma("foreign_keys = ON");
	db.exec(`
		INSERT INTO repositories (id, fullName, url, updatedAt) VALUES ('repo', 'org/repo', '/r', 1);
		INSERT INTO threads (id, repositoryId, title, updatedAt) VALUES ('t1', 'repo', 'Kept', 1);
		INSERT INTO threads (id, parentId, title, updatedAt) VALUES ('t2', 't1', 'Child', 1);
		INSERT INTO jobs (id, threadId, payload, updatedAt) VALUES ('jobs1', 't1', '{}', 1);
		INSERT INTO attachments (id, threadId, name, mimeType, size, sha256) VALUES ('attachments1', 't1', 'f.txt', 'text/plain', 1, 'h');
		INSERT INTO pull_requests (id, threadId, host, repo, url, number, source, updatedAt) VALUES ('pull_requests1', 't1', 'github', 'org/repo', 'https://x/pull/1', 1, 'user', 1);
		INSERT INTO turn_inputs (id, threadId, seq, attempt, parts, chars) VALUES ('turn_inputs1', 't1', 1, 0, '[]', 0);
		INSERT INTO thread_roots (id, threadId, memberId, position, name, path, gitDir, destination, settings) VALUES ('thread_roots1', 't1', 'm', 0, 'repo', '/r', '/r/.git', '/w', '{}');
		INSERT INTO thread_events (id, threadId, seq, branchId, event) VALUES ('thread_events1', 't1', 1, 'main', '{}');
		INSERT INTO thread_wakes (id, threadId, kind, at, reason) VALUES ('thread_wakes1', 't2', 'timer', 1, 'r');
	`);
	db.close();
	await runMigrations({ databaseFile: file, migrationsDir: lineage(null) });
	return file;
}

function client(db: Database.Database, id: string) {
	db.prepare(
		"INSERT INTO tool_clients (id, name, kind, setup, tokenHash, scope, level) VALUES (?, 'n', 'k', 's', ?, 'view', 'supervised')",
	).run(id, `hash-${id}`);
}

describe("the tool clients migration", () => {
	it("keeps every thread and its children, none of them a tool client's", async () => {
		const db = new Database(await migrateSeeded(), { readonly: true });
		expect(db.prepare("SELECT id, parentId, repositoryId, title, toolClientId FROM threads ORDER BY id").all()).toEqual([
			{ id: "t1", parentId: null, repositoryId: "repo", title: "Kept", toolClientId: null },
			{ id: "t2", parentId: "t1", repositoryId: null, title: "Child", toolClientId: null },
		]);
		expect(CHILDREN.map((table) => db.prepare(`SELECT id FROM ${table}`).pluck().all())).toEqual(
			CHILDREN.map((table) => [`${table}1`]),
		);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		db.close();
	});

	it("refuses a key twice for one client and accepts it under another", async () => {
		const db = new Database(await migrateSeeded());
		db.pragma("foreign_keys = ON");
		client(db, "c1");
		client(db, "c2");
		const request = db.prepare(
			"INSERT INTO tool_client_requests (id, toolClientId, key, tool, argsHash, origin) VALUES (?, ?, 'key', 'start', 'h', 'terminal')",
		);
		request.run("r1", "c1");
		expect(() => request.run("r2", "c1")).toThrow(
			"UNIQUE constraint failed: tool_client_requests.toolClientId, tool_client_requests.key",
		);
		request.run("r3", "c2");
		expect(db.prepare("SELECT id FROM tool_client_requests ORDER BY id").pluck().all()).toEqual(["r1", "r3"]);
		db.close();
	});
});
