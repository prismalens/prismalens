// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const ADDED = "20261228010000_schedule_outlives_thread";
/** The first step an older pre-release build never ran; only an agent could make a schedule there. */
const AFTER_OLDER_BUILD = "20261224030000_thread_batches";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");

let scratch: string;
let db: Database.Database | null = null;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "schedule-outlives-"));
});

afterEach(() => {
	db?.close();
	db = null;
	rmSync(scratch, { recursive: true, force: true });
});

/** The shipped migrations up to this one, with or without it, or as the older build had them. */
function lineage(which: "older" | "before" | "through"): string {
	const end = which === "older" ? AFTER_OLDER_BUILD : ADDED;
	const source = resolveMigrationsDir();
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of readdirSync(source))
		if (!name.includes(".") && (name < end || (which === "through" && name === ADDED)))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

type Column = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };
type ForeignKey = { id: number; table: string; from: string; to: string; on_delete: string; on_update: string };
type Index = { name: string; unique: number; partial: number };

const tables = (d: Database.Database) =>
	d
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' AND name != '_prisma_migrations' ORDER BY name")
		.pluck()
		.all() as string[];
const columns = (d: Database.Database, table: string) => d.pragma(`table_info("${table}")`) as Column[];
const foreignKeys = (d: Database.Database, table: string) => d.pragma(`foreign_key_list("${table}")`) as ForeignKey[];

/** One row in `table` with every column set, after the rows it points at. */
function seed(d: Database.Database, table: string, done: Map<string, Record<string, unknown>>): Record<string, unknown> {
	const found = done.get(table);
	if (found) return found;
	const row: Record<string, unknown> = {};
	done.set(table, row);
	for (const c of columns(d, table)) row[c.name] = /INT|BOOL|DATE|REAL/i.test(c.type) ? 1 : `${table}.${c.name}`;
	for (const key of foreignKeys(d, table)) {
		const parent = key.table === table ? row : seed(d, key.table, done);
		row[key.from] = parent[key.to];
	}
	const names = Object.keys(row);
	d.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
	return row;
}

/** Every row, column, index and foreign key, in an order no rebuild changes. */
function snapshot(d: Database.Database) {
	return Object.fromEntries(
		tables(d).map((table) => [
			table,
			{
				rows: d.prepare(`SELECT * FROM "${table}" ORDER BY 1, 2`).all(),
				columns: columns(d, table)
					.map(({ name, type, notnull, dflt_value, pk }) => ({ name, type, notnull, dflt_value, pk }))
					.sort((a, b) => a.name.localeCompare(b.name)),
				keys: foreignKeys(d, table)
					.map(({ table: parent, from, to, on_delete, on_update }) => ({ parent, from, to, on_delete, on_update }))
					.sort((a, b) => a.from.localeCompare(b.from)),
				indexes: (d.pragma(`index_list("${table}")`) as Index[])
					.map(({ name, unique, partial }) => ({ name, unique, partial, on: (d.pragma(`index_info("${name}")`) as { name: string }[]).map((c) => c.name) }))
					.sort((a, b) => a.name.localeCompare(b.name)),
			},
		]),
	);
}

describe("the migration that lets a schedule outlive its thread", () => {
	it("changes nothing but `threadId`: optional, and set to null when its thread is removed", async () => {
		const file = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile: file, migrationsDir: lineage("before") });
		db = new Database(file);
		db.pragma("foreign_keys = OFF");
		const done = new Map<string, Record<string, unknown>>();
		const referrers = tables(db).filter((t) => foreignKeys(db as Database.Database, t).some((k) => k.table === "threads" || k.table === "cron_jobs"));
		for (const table of referrers) seed(db, table, done);
		const thread = (done.get("threads") as { id: string }).id;
		db.prepare("INSERT INTO cron_jobs (id, threadId, name, schedule, recurrence, missedPolicy, prompt, recurring, nextAt, expiresAt, lastFiredAt, pendingSince, createdBy, skipIfBusy, pausedAt, stoppedAt, skipped, createdAt) VALUES ('mine', ?, 'Mine', '0 9 * * *', '{}', 'skip', 'Look', 0, 2, 3, 4, 5, 'user', 1, 6, 7, 8, 9)").run(thread);
		expect(referrers).toEqual(expect.arrayContaining(["cron_fires", "cron_jobs", "thread_events"]));
		expect(db.pragma("foreign_key_check")).toEqual([]);
		const before = snapshot(db);
		db.close();

		expect((await runMigrations({ databaseFile: file, migrationsDir: lineage("through") })).applied).toEqual([ADDED]);

		db = new Database(file);
		const jobs = before.cron_jobs;
		if (!jobs) throw new Error("no cron_jobs table");
		expect(snapshot(db)).toEqual({
			...before,
			cron_jobs: {
				...jobs,
				columns: jobs.columns.map((c) => (c.name === "threadId" ? { ...c, notnull: 0 } : c)),
				keys: jobs.keys.map((k) => (k.from === "threadId" ? { ...k, on_delete: "SET NULL" } : k)),
			},
		});
		expect(db.pragma("foreign_key_check")).toEqual([]);

		db.pragma("foreign_keys = ON");
		db.prepare("DELETE FROM threads WHERE id = ?").run(thread);
		expect(db.prepare("SELECT threadId FROM cron_jobs WHERE id = 'mine'").all()).toEqual([{ threadId: null }]);
	});

	it("keeps every schedule of an older build as its agent's, through all the steps after it", async () => {
		const file = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile: file, migrationsDir: lineage("older") });
		db = new Database(file);
		db.pragma("foreign_keys = OFF");
		const row = seed(db, "cron_jobs", new Map());
		expect(db.pragma("foreign_key_check")).toEqual([]);
		db.close();

		const { applied } = await runMigrations({ databaseFile: file, migrationsDir: lineage("through") });

		expect([applied[0], applied.at(-1)]).toEqual([AFTER_OLDER_BUILD, ADDED]);
		db = new Database(file);
		expect(db.prepare("SELECT * FROM cron_jobs").all()).toEqual([
			{ ...row, recurrence: null, missedPolicy: "run_once", createdBy: "agent", skipIfBusy: 0, pausedAt: null, stoppedAt: null },
		]);
		expect(db.pragma("foreign_key_check")).toEqual([]);
	});
});
