// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const ADDED = "20261227010000_message_behind_apps";

let scratch: string;
let db: Database.Database | null = null;

beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "message-behind-apps-"));
});

afterEach(() => {
	// Windows keeps an open database's file, so a failed test's handle is closed first.
	db?.close();
	db = null;
	rmSync(scratch, { recursive: true, force: true });
});

/** The migrations up to this one, with or without it. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of readdirSync(source))
		if (!name.includes(".") && (which === "before" ? name < ADDED : name <= ADDED))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

it("keeps every waiting and delivered message as it was, with the apps behind it unknown", async () => {
	const databaseFile = join(scratch, "prismalens.db");
	await runMigrations({ databaseFile, migrationsDir: lineage("before") });
	db = new Database(databaseFile);
	db.exec(`
		INSERT INTO threads (id, status, updatedAt) VALUES ('to', 'completed', 1);
		INSERT INTO thread_messages (id, rootId, fromId, toId, type, text, state, requestId, createdAt, deliveredAt) VALUES
			('m1', 'gone', 'gone', 'to', 'message', 'waits', 'queued', 'r1', 1, NULL),
			('m2', 'to', 'to', 'to', 'message', 'arrived', 'delivered', 'r2', 2, 3);
	`);
	const read = () => db?.prepare("SELECT * FROM thread_messages ORDER BY id").all() as Record<string, unknown>[];
	const before = read();
	db.close();
	await runMigrations({ databaseFile, migrationsDir: lineage("through") });
	db = new Database(databaseFile, { readonly: true });

	expect(before.map((m) => m.id)).toEqual(["m1", "m2"]);
	expect(read()).toEqual(before.map((m) => ({ ...m, behindApps: null })));
});
