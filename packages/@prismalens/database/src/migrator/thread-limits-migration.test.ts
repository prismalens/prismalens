// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRATCH_ROOT = join(PACKAGE_DIR, ".tmp-migrator-tests");
const THREAD_LIMITS = "20261204110000_thread_limits";

let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "limits-"));
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe(`migration ${THREAD_LIMITS} (#1334 L10)`, () => {
	it("releases a thread paused at the ceiling and leaves a loop_guard pause and an unpaused thread alone", async () => {
		const shipped = resolveMigrationsDir();
		const lineage = join(scratch, "migrations");
		const databaseFile = join(scratch, "prismalens.db");
		const add = (name: string) => cpSync(join(shipped, name), join(lineage, name), { recursive: true });
		mkdirSync(lineage);
		const all = readdirSync(shipped, { withFileTypes: true })
			.filter((e) => e.isDirectory())
			.map((e) => e.name)
			.sort();
		expect(all).toContain(THREAD_LIMITS);
		for (const name of all.filter((n) => n < THREAD_LIMITS)) add(name);
		await runMigrations({ databaseFile, migrationsDir: lineage });

		const loopGuard = '{"reason":"loop_guard","prId":"pr-1","since":"2026-11-01T00:00:00.000Z"}';
		const seed = new Database(databaseFile);
		const insert = seed.prepare(
			`INSERT INTO "investigations" ("id", "autoPause", "updatedAt") VALUES (?, ?, CURRENT_TIMESTAMP)`,
		);
		insert.run("ceiling", '{"reason":"ceiling","since":"2026-11-01T00:00:00.000Z"}');
		insert.run("loop", loopGuard);
		insert.run("running", null);
		seed.close();

		add(THREAD_LIMITS);
		const result = await runMigrations({ databaseFile, migrationsDir: lineage });

		expect(result.applied).toEqual([THREAD_LIMITS]);
		const db = new Database(databaseFile, { readonly: true });
		const rows = db.prepare(`SELECT "id", "autoPause", "lastPersonMessageAt" FROM "investigations" ORDER BY "id"`).all();
		db.close();
		expect(rows).toEqual([
			{ id: "ceiling", autoPause: null, lastPersonMessageAt: null },
			{ id: "loop", autoPause: loopGuard, lastPersonMessageAt: null },
			{ id: "running", autoPause: null, lastPersonMessageAt: null },
		]);
	});
});
