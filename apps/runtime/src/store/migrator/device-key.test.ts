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
let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "device-key-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Every migration before this one, or up to and with it. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const names = readdirSync(source).filter((n) => !n.includes("."));
	const own = names.find((n) => n.endsWith("_device_key"));
	if (!own) throw new Error("no device key migration");
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of names)
		if (name < own || (which === "through" && name === own))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

type Row = Record<string, unknown>;

/** Every row of every table. */
function dump(from: Database.Database): Record<string, Row[]> {
	const tables = from
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_prisma_migrations' ORDER BY name",
		)
		.pluck()
		.all() as string[];
	return Object.fromEntries(
		tables.map((t) => [
			t,
			from.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all() as Row[],
		]),
	);
}

describe("the device key migration", () => {
	it("forgets the paired devices and their notification subscriptions, and leaves every other row as it was", async () => {
		const databaseFile = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile, migrationsDir: lineage("before") });
		const old = new Database(databaseFile);
		old.pragma("foreign_keys = ON");
		old.exec(`
			INSERT INTO repositories (id, fullName, url, updatedAt) VALUES ('repo', 'org/repo', '/r', 1);
			INSERT INTO threads (id, repositoryId, title, updatedAt) VALUES ('t1', 'repo', 'Kept', 1), ('t2', NULL, 'Chat', 1);
			INSERT INTO thread_events (id, threadId, seq, branchId, event) VALUES ('e1', 't1', 1, 'main', '{"kind":"agent_step","text":"hi"}');
			INSERT INTO jobs (id, threadId, payload, updatedAt) VALUES ('j1', 't2', '{"threadId":"t2"}', 1);
			INSERT INTO attachments (id, threadId, name, mimeType, size, sha256) VALUES ('a1', 't1', 'f.txt', 'text/plain', 1, 'h');
			INSERT INTO settings (id, key, value, type, category, updatedAt) VALUES ('s1', 'HARNESS', '{"harness":"opencode"}', 'json', 'ai', 1);
			INSERT INTO push_outbox (id, kind, threadId) VALUES ('p1', 'run_failed', 't2');
			INSERT INTO pairing_link (id, tokenHash, label, scopes, expiresAt, usedAt) VALUES
				('l1', 'h1', 'phone', '["threads:read"]', 9, 1),
				('l2', 'h2', 'desk', '["admin:access"]', 9, 1),
				('l3', 'h3', 'unused', '["threads:read"]', 9, NULL);
			INSERT INTO device_session (id, tokenHash, name, scopes, pairingLinkId, lastSeenAt, revokedAt) VALUES
				('d1', 'h1', 'phone', '["threads:read"]', 'l1', 3, NULL),
				('d2', 'h2', 'desk', '["admin:access"]', 'l2', NULL, 5);
			INSERT INTO push_subscription (id, deviceId, endpoint, p256dh, auth) VALUES ('n1', 'd1', 'https://push.example.test/1', 'p', 'a');
		`);
		const before = dump(old);
		old.close();
		expect(
			Object.keys(before).filter((t) => (before[t] as Row[]).length > 0),
		).toEqual([
			"attachments",
			"device_session",
			"jobs",
			"pairing_link",
			"push_outbox",
			"push_subscription",
			"repositories",
			"settings",
			"thread_events",
			"threads",
		]);

		await runMigrations({ databaseFile, migrationsDir: lineage("through") });
		const db = new Database(databaseFile);
		expect(dump(db)).toEqual({
			...before,
			device_session: [],
			push_subscription: [],
		});
		expect(db.pragma("foreign_key_check")).toEqual([]);
		db.close();
	});
});
