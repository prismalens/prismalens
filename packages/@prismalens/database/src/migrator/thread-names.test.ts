// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const RENAMED = "20261227000000_thread_names";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const DROPPED: Record<string, string[]> = {
	threads: ["rootCause", "rootCauseCategory", "kind"],
	schedules: ["kind", "runbook", "whenAsks"],
};

type Row = Record<string, unknown>;

let scratch: string;
let db: Database.Database | null = null;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "thread-names-"));
});

afterEach(() => {
	// Windows keeps an open database's file, so a failed test's handle is closed first.
	db?.close();
	db = null;
	rmSync(scratch, { recursive: true, force: true });
});

/** The migrations before this one, or up to and with it; later ones would change what it left. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of readdirSync(source)) {
		if (name.includes(".") || name > RENAMED) continue;
		if (which === "before" && name === RENAMED) continue;
		cpSync(join(source, name), join(dir, name), { recursive: true });
	}
	return dir;
}

/** Every row of every table, by table and in the order they were written. */
function dump(from: Database.Database): Record<string, Row[]> {
	const tables = from
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_prisma_migrations' ORDER BY name")
		.pluck()
		.all() as string[];
	return Object.fromEntries(tables.map((t) => [t, from.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all() as Row[]]));
}

/** Seeds a database at the version before, migrates it, and returns it with its rows from before. */
async function migrate(seed: string): Promise<{ db: Database.Database; before: Record<string, Row[]> }> {
	const file = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile: file, migrationsDir: lineage("before") });
	db = new Database(file);
	db.pragma("foreign_keys = ON");
	db.exec(seed);
	const before = dump(db);
	db.close();
	await runMigrations({ databaseFile: file, migrationsDir: lineage("through") });
	db = new Database(file, { readonly: true });
	return { db, before };
}

const SEED = `
	INSERT INTO repositories (id, fullName, url, updatedAt) VALUES ('repo', 'org/repo', '/r', 1);
	INSERT INTO threads (id, repositoryId, title, kind, rootCause, rootCauseCategory, liveTurn, triggerType, status, error, updatedAt) VALUES
		('t1', 'repo', 'Kept', 'report', 'pool', 'code', 'report', 'auto_critical', 'cancelled', 'Investigation cancelled', 1),
		('t2', NULL, 'Chat', 'chat', NULL, NULL, 'answer', 'manual', 'failed', 'The investigation cancelled itself', 1),
		('t3', NULL, 'Nightly', 'chat', NULL, NULL, NULL, 'scheduled', 'completed', NULL, 1),
		('t4', NULL, 'No type', 'chat', NULL, NULL, NULL, NULL, 'completed', NULL, 1);
	UPDATE threads SET parentId = 't1' WHERE id = 't2';
	INSERT INTO schedules (id, name, repositoryId, brief, recurrence, harness, bindingsHash, runbook, whenAsks, revision, updatedAt) VALUES ('s1', 'Nightly', 'repo', 'Look', '{}', 'claude-code', 'h', 'runbooks/a.md', 'wait', 4, 1);
	INSERT INTO jobs (id, threadId, payload, updatedAt) VALUES ('j1', 't2', '{"threadId":"t2","chat":{"text":"why?"}}', 1);
	INSERT INTO attachments (id, threadId, name, mimeType, size, sha256) VALUES ('a1', 't1', 'f.txt', 'text/plain', 1, 'h');
	INSERT INTO thread_events (id, threadId, seq, branchId, event) VALUES ('e1', 't1', 1, 'main', '{"kind":"agent_step","text":"hi"}');
	INSERT INTO push_outbox (id, kind, threadId) VALUES ('p1', 'finding_ready', 't1'), ('p2', 'run_failed', 't2'), ('p3', 'ask_waiting', 't2');
	INSERT INTO pairing_link (id, tokenHash, label, scopes, expiresAt, usedAt) VALUES
		('l1', 'h1', 'view', '["investigate:read"]', 9, 1),
		('l2', 'h2', 'runs', '["investigate:read","investigate:operate"]', 9, 1),
		('l3', 'h3', 'host', '["investigate:read","investigate:operate","admin:access"]', 9, 1),
		('l4', 'h4', 'waiting', '["investigate:read"]', 9, NULL);
	INSERT INTO device_session (id, tokenHash, name, scopes, pairingLinkId, revokedAt) VALUES
		('d1', 'h1', 'view', '["investigate:read"]', 'l1', NULL),
		('d2', 'h2', 'runs', '["investigate:read","investigate:operate"]', 'l2', 5),
		('d3', 'h3', 'host', '["investigate:read","investigate:operate","admin:access"]', 'l3', NULL);
	INSERT INTO tool_clients (id, name, claimedName, kind, address, scope, level, projects, allowedAt) VALUES ('c1', 'App', 'app', 'app', 'http://x', 'write', 'auto', '["repo"]', 1);
	INSERT INTO tool_client_records (address, kind, hash, toolClientId, payload) VALUES ('http://x', 'access', 'h', 'c1', '{"scope":"write"}');
`;

const event = (from: Database.Database, id: string) =>
	from.prepare("SELECT event FROM thread_events WHERE id = ?").pluck().get(id);

describe("the thread names migration", () => {
	it("keeps every row and value but the six dropped columns, the report push and the renamed words", async () => {
		const { db, before } = await migrate(SEED);
		const drop = (table: string, rows: Row[]) =>
			rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !DROPPED[table]?.includes(k))));
		const expected = Object.fromEntries(Object.entries(before).map(([t, rows]) => [t, drop(t, rows)]));
		const set = (table: string, id: string, values: Row) =>
			Object.assign(expected[table]?.find((r) => r.id === id) as Row, values);
		set("threads", "t1", { liveTurn: "answer", triggerType: "scheduled", error: "Thread cancelled" });
		for (const t of ["pairing_link", "device_session"])
			for (const r of expected[t] as Row[]) r.scopes = String(r.scopes).replaceAll("investigate:", "threads:");
		expected.push_outbox = (expected.push_outbox as Row[]).filter((r) => r.id !== "p1");

		expect(dump(db)).toEqual(expected);
		expect(before.device_session).toHaveLength(3);
		expect(db.pragma("foreign_key_check")).toEqual([]);
	});

	it("gives each device and unused link the same access under the new names", async () => {
		const { db } = await migrate(SEED);
		expect(db.prepare("SELECT id, scopes, revokedAt FROM device_session ORDER BY id").all()).toEqual([
			{ id: "d1", scopes: '["threads:read"]', revokedAt: null },
			{ id: "d2", scopes: '["threads:read","threads:operate"]', revokedAt: 5 },
			{ id: "d3", scopes: '["threads:read","threads:operate","admin:access"]', revokedAt: null },
		]);
		expect(db.prepare("SELECT scopes FROM pairing_link WHERE id = 'l4'").pluck().get()).toBe('["threads:read"]');
	});

	it("rewords a stop, a follow-up and a quote only where the word is the event's own value", async () => {
		const said = JSON.stringify({ kind: "agent_step", text: '{"message":"investigation cancelled","kind":"report","followUp":"continue"}' });
		const call = '{"kind":"harness_tool_call","args":{"kind":"report","followUp":"continue","message":"investigation cancelled"}}';
		const quote = (kind: string) => `{"source":{"threadId":"t1","kind":"${kind}"},"text":"x"}`;
		const { db } = await migrate(`
			INSERT INTO threads (id, title, updatedAt) VALUES ('t1', 'T', 1);
			INSERT INTO thread_events (id, threadId, seq, branchId, event) VALUES
				('stop', 't1', 1, 'main', '{"kind":"error","message":"investigation cancelled"}'),
				('follow', 't1', 2, 'main', '{"kind":"operator_message","text":"go","followUp":"continue","quotes":[${quote("report")}]}'),
				('queued', 't1', 3, 'main', '{"kind":"message_queued","text":"go","quotes":[${quote("report")},${quote("diff")}]}'),
				('said', 't1', 4, 'main', '${said}'),
				('call', 't1', 5, 'main', '${call}'),
				('corrupt', 't1', 6, 'main', '{"kind":"error","message":"investigation cancelled');
			INSERT INTO composer_drafts (scope, body, updatedAt) VALUES ('thread:t1', '{"version":1,"text":"","quotes":[${quote("report")}]}', 1);
			INSERT INTO queue_items (id, threadId, senderKind, text, extras, editDraft) VALUES ('q1', 't1', 'person', 'x', '{"quotes":[${quote("report")}]}', '{"quotes":[${quote("report")}]}');
			INSERT INTO jobs (id, threadId, payload, updatedAt) VALUES ('j1', 't1', '{"threadId":"t1","chat":{"text":"x","context":{"quotes":[${quote("report")}]}}}', 1);
		`);
		expect(event(db, "stop")).toBe('{"kind":"error","message":"thread cancelled"}');
		expect(event(db, "follow")).toBe(`{"kind":"operator_message","text":"go","followUp":"chat","quotes":[${quote("transcript")}]}`);
		expect(event(db, "queued")).toBe(`{"kind":"message_queued","text":"go","quotes":[${quote("transcript")},${quote("diff")}]}`);
		expect(event(db, "said")).toBe(said);
		expect(event(db, "call")).toBe(call);
		expect(event(db, "corrupt")).toBe('{"kind":"error","message":"investigation cancelled');
		expect(db.prepare("SELECT body FROM composer_drafts").pluck().get()).toBe(`{"version":1,"text":"","quotes":[${quote("transcript")}]}`);
		expect(db.prepare("SELECT extras, editDraft FROM queue_items").get()).toEqual({
			extras: `{"quotes":[${quote("transcript")}]}`,
			editDraft: `{"quotes":[${quote("transcript")}]}`,
		});
		expect(db.prepare("SELECT payload FROM jobs").pluck().get()).toBe(
			`{"threadId":"t1","chat":{"text":"x","context":{"quotes":[${quote("transcript")}]}}}`,
		);
	});
});
