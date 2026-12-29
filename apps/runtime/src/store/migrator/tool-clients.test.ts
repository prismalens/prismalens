// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const ADDED = "20261224020000_tool_clients";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const CHILDREN = [
	"jobs",
	"attachments",
	"pull_requests",
	"turn_inputs",
	"thread_roots",
	"thread_events",
	"thread_wakes",
];

let scratch: string;
let opened: Database.Database | null = null;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "tool-clients-"));
});

afterEach(() => {
	// Windows keeps an open database's file, so a failed test's handle is closed first.
	opened?.close();
	opened = null;
	rmSync(scratch, { recursive: true, force: true });
});

/** The migrations before this one, or up to and with it; later ones would change what it left. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of readdirSync(source)) {
		if (name.includes(".") || name > ADDED) continue;
		if (which === "before" && name === ADDED) continue;
		cpSync(join(source, name), join(dir, name), { recursive: true });
	}
	return dir;
}

/** A database with threads from before the migration, then migrated. */
async function migrateSeeded(): Promise<string> {
	const file = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile: file, migrationsDir: lineage("before") });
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
	await runMigrations({ databaseFile: file, migrationsDir: lineage("through") });
	return file;
}

async function migrated(): Promise<Database.Database> {
	const db = new Database(await migrateSeeded());
	opened = db;
	db.pragma("foreign_keys = ON");
	return db;
}

function app(db: Database.Database, id: string, signInId: string | null = null) {
	db.prepare(
		"INSERT INTO tool_clients (id, name, claimedName, kind, address, scope, level, signInId, allowedAt) VALUES (?, 'n', 'n', 'other', 'local', 'view', 'supervised', ?, 1)",
	).run(id, signInId);
}

function request(db: Database.Database, id: string, appId: string) {
	db.prepare(
		"INSERT INTO tool_client_requests (id, toolClientId, signInId, key, tool, argsHash) VALUES (?, ?, 's', 'key', 'start', 'h')",
	).run(id, appId);
}

function storedRecord(
	db: Database.Database,
	address: string,
	appId: string | null,
) {
	db.prepare(
		"INSERT INTO tool_client_records (address, kind, hash, toolClientId, payload) VALUES (?, 'AccessToken', 'same', ?, '{}')",
	).run(address, appId);
}

function appEvent(db: Database.Database, id: string, appId: string) {
	db.prepare(
		"INSERT INTO tool_client_events (id, toolClientId, at, by, what, threadId) VALUES (?, ?, 1, 'app', 'sent', 't1')",
	).run(id, appId);
}

const ids = (db: Database.Database, table: string) =>
	db.prepare(`SELECT id FROM ${table} ORDER BY id`).pluck().all();

describe("the tool clients migration", () => {
	it("keeps every thread and what hangs on it, none of them an app's", async () => {
		const db = await migrated();
		expect(
			db
				.prepare(
					"SELECT id, parentId, repositoryId, title, toolClientId FROM threads ORDER BY id",
				)
				.all(),
		).toEqual([
			{
				id: "t1",
				parentId: null,
				repositoryId: "repo",
				title: "Kept",
				toolClientId: null,
			},
			{
				id: "t2",
				parentId: "t1",
				repositoryId: null,
				title: "Child",
				toolClientId: null,
			},
		]);
		expect(CHILDREN.map((table) => ids(db, table))).toEqual(
			CHILDREN.map((table) => [`${table}1`]),
		);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
	});

	it("deleting an app clears its threads' link and drops its events, records and requests", async () => {
		const db = await migrated();
		app(db, "c1");
		app(db, "c2");
		db.exec("UPDATE threads SET toolClientId = 'c1' WHERE id = 't1'");
		db.exec("UPDATE threads SET toolClientId = 'c2' WHERE id = 't2'");
		appEvent(db, "e1", "c1");
		appEvent(db, "e2", "c2");
		storedRecord(db, "local", "c1");
		storedRecord(db, "https", "c2");
		request(db, "r1", "c1");
		request(db, "r2", "c2");
		db.exec("DELETE FROM tool_clients WHERE id = 'c1'");
		expect(
			db.prepare("SELECT id, toolClientId FROM threads ORDER BY id").all(),
		).toEqual([
			{ id: "t1", toolClientId: null },
			{ id: "t2", toolClientId: "c2" },
		]);
		expect(ids(db, "tool_client_events")).toEqual(["e2"]);
		expect(
			db.prepare("SELECT toolClientId FROM tool_client_records").pluck().all(),
		).toEqual(["c2"]);
		expect(ids(db, "tool_client_requests")).toEqual(["r2"]);
	});

	it("deleting a thread keeps its event, with no thread", async () => {
		const db = await migrated();
		app(db, "c1");
		appEvent(db, "e1", "c1");
		db.exec("DELETE FROM threads WHERE id = 't1'");
		expect(
			db.prepare("SELECT id, threadId FROM tool_client_events").all(),
		).toEqual([{ id: "e1", threadId: null }]);
	});

	it("refuses a request key twice for one app and accepts it for another", async () => {
		const db = await migrated();
		app(db, "c1");
		app(db, "c2");
		request(db, "r1", "c1");
		expect(() => request(db, "r2", "c1")).toThrow(
			"UNIQUE constraint failed: tool_client_requests.toolClientId, tool_client_requests.key",
		);
		request(db, "r3", "c2");
		expect(ids(db, "tool_client_requests")).toEqual(["r1", "r3"]);
	});

	it("refuses a sign-in id twice and accepts two apps with none", async () => {
		const db = await migrated();
		app(db, "c1", "s1");
		expect(() => app(db, "c2", "s1")).toThrow(
			"UNIQUE constraint failed: tool_clients.signInId",
		);
		app(db, "c3");
		app(db, "c4");
		expect(ids(db, "tool_clients")).toEqual(["c1", "c3", "c4"]);
	});

	it("accepts the same record hash under another address, not under the same one", async () => {
		const db = await migrated();
		storedRecord(db, "local", null);
		storedRecord(db, "https", null);
		expect(() => storedRecord(db, "local", null)).toThrow(
			"UNIQUE constraint failed: tool_client_records.address, tool_client_records.kind, tool_client_records.hash",
		);
		expect(
			db
				.prepare("SELECT address FROM tool_client_records ORDER BY address")
				.pluck()
				.all(),
		).toEqual(["https", "local"]);
	});
});
