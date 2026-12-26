// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const BASE = "20261225160000";
const ADDED = "20261226170000_cron_times";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");

let scratch: string;
let db: Database.Database | null = null;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "cron-times-"));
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

describe("the cron times migration", () => {
	it("keeps every job's own values, gives them no recurrence and `run_once`, and keeps both indexes", async () => {
		const file = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile: file, migrationsDir: lineage("before") });
		db = new Database(file);
		db.exec(`
			INSERT INTO threads (id, title, updatedAt) VALUES ('t1', 'One', 1);
			INSERT INTO cron_jobs (id, threadId, name, schedule, prompt, recurring, nextAt, expiresAt, lastFiredAt, pendingSince, skipped, createdAt, createdBy, skipIfBusy, pausedAt, stoppedAt) VALUES
				('recurring', 't1', 'Daily', '0 9 * * *', 'Check the build', 1, 11, 12, 13, 14, 15, 16, 'agent', 1, NULL, NULL),
				('oneshot', 't1', 'Once', '30 8 1 1 *', 'Say hello', 0, 21, NULL, NULL, NULL, 0, 26, 'user', 0, NULL, NULL),
				('paused', 't1', 'Paused', '0 * * * *', 'Look', 1, 31, NULL, NULL, NULL, 0, 36, 'user', 0, 37, NULL),
				('stopped', 't1', 'Stopped', '15 * * * *', 'Watch', 1, 41, 42, NULL, NULL, 2, 46, 'agent', 0, NULL, 47);
		`);
		const jobs = () => db?.prepare("SELECT * FROM cron_jobs ORDER BY id").all();
		const stored = jobs() as Record<string, unknown>[];
		expect(stored.map((j) => j.id)).toEqual(["oneshot", "paused", "recurring", "stopped"]);
		db.close();

		expect((await runMigrations({ databaseFile: file, migrationsDir: lineage("through") })).applied).toEqual([ADDED]);

		db = new Database(file);
		expect(jobs()).toEqual(stored.map((job) => ({ ...job, recurrence: null, missedPolicy: "run_once" })));
		expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cron_jobs' AND sql IS NOT NULL ORDER BY name").pluck().all()).toEqual(["cron_jobs_nextAt_idx", "cron_jobs_threadId_idx"]);
	});
});
