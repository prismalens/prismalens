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

let scratch: string;
let db: Database.Database | null = null;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "cron-fires-"));
});

afterEach(() => {
	db?.close();
	db = null;
	rmSync(scratch, { recursive: true, force: true });
});

describe("cron jobs on a fresh database", () => {
	it("defaults new jobs to active agent jobs, indexes them and cascades thread deletion", async () => {
		const file = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile: file, migrationsDir: resolveMigrationsDir() });
		db = new Database(file);
		db.exec(`
			INSERT INTO threads (id, title, updatedAt) VALUES ('t1', 'One', 1), ('t2', 'Two', 1);
			INSERT INTO cron_jobs (id, threadId, name, schedule, prompt, recurring, nextAt, expiresAt, lastFiredAt, pendingSince, skipped, createdAt) VALUES
				('full', 't1', 'Daily', '0 9 * * *', 'Check the build', 1, 11, 12, 13, 14, 15, 16),
				('bare', 't2', 'Once', '30 8 1 1 *', 'Say hello', 0, NULL, NULL, NULL, NULL, 0, 26);
		`);
		const jobs = db.prepare("SELECT createdBy, skipIfBusy, pausedAt, stoppedAt FROM cron_jobs").all();
		const added = { createdBy: "agent", skipIfBusy: 0, pausedAt: null, stoppedAt: null };
		expect(jobs).toEqual([added, added]);
		expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cron_jobs' AND sql IS NOT NULL ORDER BY name").pluck().all()).toEqual(["cron_jobs_nextAt_idx", "cron_jobs_threadId_idx"]);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		db.pragma("foreign_keys = ON");
		db.exec("DELETE FROM threads WHERE id = 't1'");
		expect(db.prepare("SELECT id FROM cron_jobs").pluck().all()).toEqual(["bare"]);
	});
});
