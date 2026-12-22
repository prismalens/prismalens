// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const RETIRED = "20261223000000_retired_operations";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const GRANT = '[{"kind":"execute","identity":"b"}]';

let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "retired-ops-"));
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

// Rows an install made under the operations workflow: a thread, its job and file on an incident and a service.
async function migrateSeeded(): Promise<string> {
	const file = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile: file, migrationsDir: lineage(RETIRED) });
	const db = new Database(file);
	db.pragma("foreign_keys = ON");
	db.exec(`
		INSERT INTO services (id, name, updatedAt) VALUES ('svc', 'api', 1);
		INSERT INTO incidents (id, number, title, serviceId, updatedAt) VALUES ('inc', 1, 'Down', 'svc', 1);
		INSERT INTO repositories (id, fullName, url, updatedAt) VALUES ('repo', 'org/repo', '/r', 1);
		INSERT INTO threads (id, incidentId, serviceId, repositoryId, title, updatedAt) VALUES ('t1', 'inc', 'svc', 'repo', 'Kept', 1);
		INSERT INTO threads (id, parentId, title, updatedAt) VALUES ('t2', 't1', 'Child', 1);
		INSERT INTO jobs (id, threadId, incidentId, payload, updatedAt) VALUES ('j1', 't1', 'inc', '{}', 1);
		INSERT INTO attachments (id, incidentId, threadId, name, mimeType, size, sha256) VALUES ('a1', 'inc', 't1', 'f.txt', 'text/plain', 1, 'h');
		INSERT INTO pull_requests (id, threadId, host, repo, url, number, source, updatedAt) VALUES ('pr1', 't1', 'github', 'org/repo', 'https://x/pull/1', 1, 'user', 1);
		INSERT INTO turn_inputs (id, threadId, seq, attempt, parts, chars) VALUES ('ti1', 't1', 1, 0, '[]', 0);
		INSERT INTO thread_roots (id, threadId, memberId, position, name, path, gitDir, destination, settings) VALUES ('tr1', 't1', 'm', 0, 'repo', '/r', '/r/.git', '/w', '{}');
		INSERT INTO schedules (id, name, serviceId, brief, recurrence, harness, bindingsHash, alwaysAllow, updatedAt) VALUES ('s-svc', 'On service', 'svc', 'b', '{}', 'claude-code', 'h', '${GRANT}', 1);
		UPDATE schedules SET revision = 4;
		INSERT INTO schedules (id, name, repositoryId, brief, recurrence, harness, bindingsHash, alwaysAllow, updatedAt) VALUES ('s-repo', 'On project', 'repo', 'b', '{}', 'claude-code', 'h', '${GRANT}', 1);
		INSERT INTO schedule_ticks (id, scheduleId, scheduledFor, outcome, revision) VALUES ('tick', 's-svc', 1, 'started', 1);
		INSERT INTO schedule_roots (id, scheduleId, memberId, position, name, path, gitDir, destination) VALUES ('sr1', 's-repo', 'm', 0, 'repo', '/r', '/r/.git', '/w');
	`);
	db.close();
	await runMigrations({ databaseFile: file, migrationsDir: lineage(null) });
	return file;
}

describe("the retired operations migration", () => {
	it("keeps every thread, job, file, schedule and their children, without the incident and service columns", async () => {
		const db = new Database(await migrateSeeded(), { readonly: true });
		const ids = (table: string) =>
			db.prepare(`SELECT id FROM ${table} ORDER BY id`).pluck().all();
		expect(ids("threads")).toEqual(["t1", "t2"]);
		expect(db.prepare("SELECT parentId, repositoryId FROM threads ORDER BY id").all()).toEqual([
			{ parentId: null, repositoryId: "repo" },
			{ parentId: "t1", repositoryId: null },
		]);
		expect(ids("jobs")).toEqual(["j1"]);
		expect(ids("attachments")).toEqual(["a1"]);
		expect(ids("pull_requests")).toEqual(["pr1"]);
		expect(ids("turn_inputs")).toEqual(["ti1"]);
		expect(ids("thread_roots")).toEqual(["tr1"]);
		expect(ids("schedules")).toEqual(["s-repo", "s-svc"]);
		expect(ids("schedule_ticks")).toEqual(["tick"]);
		expect(ids("schedule_roots")).toEqual(["sr1"]);
		const columns = (table: string) =>
			db.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
		const tables = ["threads", "jobs", "attachments", "schedules"];
		expect(
			tables.map((table) => [table, columns(table).filter((c) => c === "incidentId" || c === "serviceId")]),
		).toEqual(tables.map((table) => [table, []]));
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		db.close();
	});

	it("drops a service schedule's remembered asks, since it now runs on nothing, and keeps a project schedule's", async () => {
		const db = new Database(await migrateSeeded(), { readonly: true });
		expect(db.prepare("SELECT id, alwaysAllow FROM schedules ORDER BY id").all()).toEqual([
			{ id: "s-repo", alwaysAllow: GRANT },
			{ id: "s-svc", alwaysAllow: null },
		]);
		db.close();
	});

	it("advances a service schedule's revision, so an ask from a run before the upgrade cannot save a grant, and keeps a project schedule's", async () => {
		const db = new Database(await migrateSeeded(), { readonly: true });
		expect(db.prepare("SELECT id, revision FROM schedules ORDER BY id").all()).toEqual([
			{ id: "s-repo", revision: 1 },
			{ id: "s-svc", revision: 5 },
		]);
		db.close();
	});

	it("drops the service, incident, alert, event and timeline tables", async () => {
		const db = new Database(await migrateSeeded(), { readonly: true });
		const gone = [
			"services", "service_repositories", "service_dependencies", "service_integrations",
			"incidents", "alerts", "alert_source_alerts", "events", "timeline_entries",
		];
		expect(
			db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${gone.map(() => "?").join(",")})`).all(...gone),
		).toEqual([]);
		db.close();
	});
});
