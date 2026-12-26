// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const REBUILT = "20261224040000_cron_fires";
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

/** The shipped migrations up to this one, with or without it. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of readdirSync(source))
		if (!name.includes(".") && (name < REBUILT || (which === "through" && name === REBUILT)))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

describe("the cron fires migration, which rebuilds cron_jobs", () => {
	it("keeps every job's own values, gives the new columns their defaults and keeps both indexes", async () => {
		const file = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile: file, migrationsDir: lineage("before") });
		db = new Database(file);
		db.exec(`
			INSERT INTO threads (id, title, updatedAt) VALUES ('t1', 'One', 1), ('t2', 'Two', 1);
			INSERT INTO cron_jobs (id, threadId, name, schedule, prompt, recurring, nextAt, expiresAt, lastFiredAt, pendingSince, skipped, createdAt) VALUES
				('full', 't1', 'Daily', '0 9 * * *', 'Check the build', 1, 11, 12, 13, 14, 15, 16),
				('bare', 't2', 'Once', '30 8 1 1 *', 'Say hello', 0, NULL, NULL, NULL, NULL, 0, 26);
		`);
		const jobs = () => db?.prepare("SELECT * FROM cron_jobs ORDER BY id").all();
		const stored = jobs() as Record<string, unknown>[];
		expect(stored).toHaveLength(2);
		db.close();

		expect((await runMigrations({ databaseFile: file, migrationsDir: lineage("through") })).applied).toEqual([REBUILT]);

		db = new Database(file);
		const added = { createdBy: "agent", skipIfBusy: 0, pausedAt: null, stoppedAt: null };
		expect(jobs()).toEqual(stored.map((job) => ({ ...job, ...added })));
		expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cron_jobs' AND sql IS NOT NULL ORDER BY name").pluck().all()).toEqual(["cron_jobs_nextAt_idx", "cron_jobs_threadId_idx"]);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		db.pragma("foreign_keys = ON");
		db.exec("DELETE FROM threads WHERE id = 't1'");
		expect(db.prepare("SELECT id FROM cron_jobs").pluck().all()).toEqual(["bare"]);
	});
});
