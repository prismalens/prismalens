// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const BASE = "20261231090000";
const ADDED = "20270102100000_agent_speed";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");

let scratch: string;
let db: Database.Database | null = null;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "agent-speed-"));
});

afterEach(() => {
	db?.close();
	db = null;
	rmSync(scratch, { recursive: true, force: true });
});

/** The shipped migrations through BASE, with or without the one added after it. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of readdirSync(source))
		if (!name.includes(".") && (name.slice(0, BASE.length) <= BASE || (which === "through" && name === ADDED)))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

describe("the agent speed migration", () => {
	it("turns each stored Fast into its agent's own speed value, on threads, their agents' sessions and schedules", async () => {
		const file = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile: file, migrationsDir: lineage("before") });
		db = new Database(file);
		const sessions = JSON.stringify({
			"claude-code": { acpSessionId: "a", fast: true, model: "opus" },
			"instance-1": { harness: "codex", acpSessionId: "b", fast: false },
			opencode: { acpSessionId: "c", fast: null },
		});
		const add = db.prepare("INSERT INTO threads (id, title, updatedAt, harness, fast, agentSessions) VALUES (?, 'One', 1, ?, ?, ?)");
		add.run("claude-on", "claude-code", 1, sessions);
		add.run("claude-off", "claude-code", 0, null);
		add.run("codex-on", "codex", 1, "not json");
		add.run("codex-off", "codex", 0, null);
		add.run("other", "opencode", 1, null);
		add.run("unset", "codex", null, null);
		const columns = (db.prepare("SELECT name FROM pragma_table_info('schedules') WHERE \"notnull\" = 1 AND dflt_value IS NULL AND name NOT IN ('id', 'harness')").pluck().all() as string[]);
		const schedule = db.prepare(`INSERT INTO schedules (id, harness, fast, ${columns.join(", ")}) VALUES (?, ?, ?, ${columns.map(() => "1").join(", ")})`);
		schedule.run("s-claude", "claude-code", 1);
		schedule.run("s-codex", "codex", 1);
		schedule.run("s-unset", "codex", null);
		db.close();

		expect((await runMigrations({ databaseFile: file, migrationsDir: lineage("through") })).applied).toEqual([ADDED]);

		db = new Database(file);
		const speeds = (table: string) => Object.fromEntries((db?.prepare(`SELECT id, speed FROM ${table}`).raw().all() ?? []) as [string, string | null][]);
		expect(speeds("threads")).toEqual({
			"claude-on": "true",
			"claude-off": "false",
			"codex-on": "fast",
			"codex-off": "off",
			other: null,
			unset: null,
		});
		expect(speeds("schedules")).toEqual({ "s-claude": "true", "s-codex": "fast", "s-unset": null });
		const stored = (id: string) => db?.prepare("SELECT agentSessions FROM threads WHERE id = ?").pluck().get(id) as string;
		expect(JSON.parse(stored("claude-on"))).toEqual({
			"claude-code": { acpSessionId: "a", speed: "true", model: "opus" },
			"instance-1": { harness: "codex", acpSessionId: "b", speed: "off" },
			opencode: { acpSessionId: "c", speed: null },
		});
		expect(stored("codex-on")).toBe("not json");
	});
});
