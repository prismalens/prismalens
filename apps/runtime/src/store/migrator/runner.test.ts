// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupsNewestFirst, WORKSPACE_LOCK_FILE } from "../../host/config/index.js";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { defaultDatabaseFile, MigrationError, runMigrations,
	PRE_RELEASE_INIT,
	RELEASE_05_INIT,
} from "./runner.js";
import { forgetUnproven, recordUnproven, stagedRestore, stageRestore, unprovenBackup } from "./restore.js";

const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");

/**
 * The one migration this repo ships and the checksum it records, re-pinned at the 0.6.0 cut (#1468).
 * Once history.json is frozen, a diff here means an edited shipped migration: revert the SQL, never re-pin.
 */
const SHIPPED_INIT = "20261231000000_baseline_060";
const SHIPPED_INIT_CHECKSUM =
	"1d8ebef02bdeb5172743ba6bc90decc7eb1460c29a90c1d605061907da8a8c49";

/** Prisma's own `_prisma_migrations` DDL, as SQLite stores it in sqlite_master. */
const PRISMA_LEDGER_DDL = `CREATE TABLE "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)`;

const BASE = "20260101000000_base";
const ADD_COLOUR = "20260102000000_add_colour";
const BROKEN = "20260103000000_broken";
const ADD_SHADE = "20260102000000_add-shade";
const BROKEN_SHADE = "20260103000000_broken-shade";

const FIXTURE_SQL: Record<string, string> = {
	"20261212000000_baseline_060": `CREATE TABLE legacy (id TEXT PRIMARY KEY);`,
	[RELEASE_05_INIT]: `CREATE TABLE "legacy" ("id" TEXT NOT NULL PRIMARY KEY);
`,
	[PRE_RELEASE_INIT]: `CREATE TABLE "legacy" ("id" TEXT NOT NULL PRIMARY KEY);
`,
	[BASE]: `-- CreateTable
CREATE TABLE "widget" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL
);
`,
	[ADD_COLOUR]: `-- AlterTable
ALTER TABLE "widget" ADD COLUMN "colour" TEXT;
`,
	// A valid statement followed by an invalid one: proves the whole pass is
	// atomic, not just each statement.
	[ADD_SHADE]: `CREATE TABLE "shade" ("id" TEXT NOT NULL PRIMARY KEY);
`,
	[BROKEN_SHADE]: `THIS IS NOT SQL;
`,
	[BROKEN]: `CREATE TABLE "gadget" ("id" TEXT NOT NULL PRIMARY KEY);
THIS IS NOT SQL;
`,
};

let scratch: string;

/** Materialise a fixture migration lineage containing exactly `names`. */
function lineage(names: string[]): string {
	const dir = mkdtempSync(join(scratch, "migrations-"));
	for (const name of names) {
		mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(join(dir, name, "migration.sql"), FIXTURE_SQL[name]);
	}
	return dir;
}

function dbFile(name = "prismalens.db"): string {
	return join(scratch, name);
}

interface LedgerRow {
	id: string;
	checksum: string;
	migration_name: string;
	finished_at: number | null;
	rolled_back_at: number | null;
	started_at: number;
	applied_steps_count: number;
}

function readLedger(file: string): LedgerRow[] {
	const db = new Database(file, { readonly: true });
	try {
		return db
			.prepare(
				`SELECT * FROM "_prisma_migrations" ORDER BY "migration_name"`,
			)
			.all() as LedgerRow[];
	} finally {
		db.close();
	}
}

function tableNames(file: string): string[] {
	const db = new Database(file, { readonly: true });
	try {
		return (
			db
				.prepare(
					`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
				)
				.all() as { name: string }[]
		).map((r) => r.name);
	} finally {
		db.close();
	}
}

function sha256OfFile(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function backupsIn(dir: string): string[] {
	const backups = join(dir, "backups");
	return existsSync(backups) ? readdirSync(backups) : [];
}

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "case-"));
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("runMigrations — fresh database", () => {
	it("creates the database and applies every shipped migration in order", async () => {
		const migrationsDir = lineage([BASE, ADD_COLOUR]);
		const file = dbFile();
		expect(existsSync(file)).toBe(false);

		const result = await runMigrations({ databaseFile: file, migrationsDir });

		expect(result.status).toBe("applied");
		expect(result.applied).toEqual([BASE, ADD_COLOUR]);
		expect(result.alreadyApplied).toEqual([]);
		expect(result.backupFile).toBeNull();

		expect(tableNames(file)).toContain("widget");
		const columns = new Database(file, { readonly: true });
		const cols = (
			columns.prepare(`PRAGMA table_info("widget")`).all() as { name: string }[]
		).map((c) => c.name);
		columns.close();
		expect(cols).toEqual(["id", "name", "colour"]);
	});

	it("records the ledger exactly the way Prisma does", async () => {
		const migrationsDir = lineage([BASE, ADD_COLOUR]);
		const file = dbFile();

		await runMigrations({ databaseFile: file, migrationsDir });

		const rows = readLedger(file);
		expect(rows.map((r) => r.migration_name)).toEqual([BASE, ADD_COLOUR]);
		for (const row of rows) {
			expect(row.checksum).toBe(
				sha256OfFile(join(migrationsDir, row.migration_name, "migration.sql")),
			);
			expect(row.finished_at).not.toBeNull();
			expect(row.rolled_back_at).toBeNull();
			expect(row.applied_steps_count).toBe(1);
			expect(row.started_at).toBeLessThanOrEqual(row.finished_at as number);
			expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
		}

		// Byte-identical to the table `prisma migrate deploy` creates, so a
		// database this runner bootstrapped stays legible to the Prisma CLI.
		const db = new Database(file, { readonly: true });
		const ddl = db
			.prepare(
				`SELECT sql FROM sqlite_master WHERE name = '_prisma_migrations'`,
			)
			.get() as { sql: string };
		db.close();
		expect(ddl.sql).toBe(PRISMA_LEDGER_DDL);
	});

	it("applies the migrations this repo actually ships", async () => {
		const file = dbFile();

		const result = await runMigrations({
			databaseFile: file,
			migrationsDir: resolveMigrationsDir(),
		});

		expect(result.applied).toContain(SHIPPED_INIT);
		const rows = readLedger(file);
		expect(rows.map((r) => r.migration_name)).toContain(SHIPPED_INIT);
		// Tables from the real init migration are present.
		expect(tableNames(file)).toEqual(
			expect.arrayContaining(["threads", "repositories"]),
		);

		// Pinned to the checksum a real `prisma migrate deploy` recorded for this
		// migration. Editing the shipped SQL fails here — which is the point:
		// history is append-only, and an edited migration is unreconcilable with
		// every database already in the wild.
		expect(sha256OfFile(join(result.migrationsDir as string, SHIPPED_INIT, "migration.sql"))).toBe(
			SHIPPED_INIT_CHECKSUM,
		);
		expect(rows.find((r) => r.migration_name === SHIPPED_INIT)?.checksum).toBe(
			SHIPPED_INIT_CHECKSUM,
		);
	});
});

describe("runMigrations — already current database", () => {
	it("is a no-op on the second run", async () => {
		const migrationsDir = lineage([BASE, ADD_COLOUR]);
		const file = dbFile();

		await runMigrations({ databaseFile: file, migrationsDir });
		const before = readLedger(file);

		const second = await runMigrations({ databaseFile: file, migrationsDir });

		expect(second.status).toBe("up-to-date");
		expect(second.applied).toEqual([]);
		expect(second.alreadyApplied).toEqual([BASE, ADD_COLOUR]);
		expect(second.backupFile).toBeNull();

		const after = readLedger(file);
		expect(after).toEqual(before);
		expect(backupsIn(scratch)).toEqual([]);
	});
});

describe("runMigrations — partially migrated database", () => {
	it("advances to current and preserves the data already there", async () => {
		const file = dbFile();
		const partial = lineage([BASE]);
		await runMigrations({ databaseFile: file, migrationsDir: partial });

		const seed = new Database(file);
		seed
			.prepare(`INSERT INTO "widget" ("id", "name") VALUES (?, ?)`)
			.run("w1", "spinner");
		seed.close();

		const full = lineage([BASE, ADD_COLOUR]);
		const result = await runMigrations({ databaseFile: file, migrationsDir: full });

		expect(result.status).toBe("applied");
		expect(result.applied).toEqual([ADD_COLOUR]);
		expect(result.alreadyApplied).toEqual([BASE]);

		const db = new Database(file, { readonly: true });
		const row = db
			.prepare(`SELECT "id", "name", "colour" FROM "widget"`)
			.get() as { id: string; name: string; colour: string | null };
		db.close();
		expect(row).toEqual({ id: "w1", name: "spinner", colour: null });

		expect(readLedger(file).map((r) => r.migration_name)).toEqual([
			BASE,
			ADD_COLOUR,
		]);
	});

	it("backs the database up before writing to it", async () => {
		const file = dbFile();
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		const seed = new Database(file);
		seed
			.prepare(`INSERT INTO "widget" ("id", "name") VALUES (?, ?)`)
			.run("w1", "spinner");
		seed.close();

		const result = await runMigrations({
			databaseFile: file,
			migrationsDir: lineage([BASE, ADD_COLOUR]),
		});

		expect(result.backupFile).not.toBeNull();
		expect(existsSync(result.backupFile as string)).toBe(true);
		// The backup is the PRE-migration state: it has no `colour` column.
		const backup = new Database(result.backupFile as string, { readonly: true });
		const cols = (
			backup.prepare(`PRAGMA table_info("widget")`).all() as { name: string }[]
		).map((c) => c.name);
		const preserved = backup
			.prepare(`SELECT "name" FROM "widget"`)
			.get() as { name: string };
		backup.close();
		expect(cols).toEqual(["id", "name"]);
		expect(preserved.name).toBe("spinner");
	});

	it("names a backup only once it is whole, and clears one cut short by the run before", async () => {
		const file = dbFile();
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		const next = lineage([BASE, ADD_COLOUR]);
		const cutShort = vi.spyOn(Database.prototype, "backup").mockImplementation(async (to: string) => {
			writeFileSync(to, "half a data");
			throw new Error("killed");
		});
		await expect(runMigrations({ databaseFile: file, migrationsDir: next })).rejects.toThrow("killed");
		cutShort.mockRestore();
		expect(backupsNewestFirst(join(scratch, "backups"))).toEqual([]);
		expect(backupsIn(scratch)).toHaveLength(1);

		const result = await runMigrations({ databaseFile: file, migrationsDir: next });
		expect(backupsIn(scratch).map((name) => join(scratch, "backups", name))).toEqual([result.backupFile]);
	});

	it("finishes a committed restore before it reads the database, and the next upgrade keeps that backup", async () => {
		const file = dbFile();
		const old = lineage([BASE]);
		const next = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: old });
		const upgraded = await runMigrations({ databaseFile: file, migrationsDir: next });
		const backup = upgraded.backupFile as string;
		await stageRestore(file, backup);

		// Read as it stands, the upgraded database is version skew to the old build.
		const restored = await runMigrations({ databaseFile: file, migrationsDir: old });
		expect(restored.applied).toEqual([]);
		expect(readLedger(file).map((row) => row.migration_name)).toEqual([BASE]);
		expect(existsSync(stagedRestore(file))).toBe(false);

		const again = await runMigrations({ databaseFile: file, migrationsDir: next });
		expect(again.applied).toEqual([ADD_COLOUR]);
		expect(backupsIn(scratch).map((name) => join(scratch, "backups", name)).sort()).toEqual(
			[backup, again.backupFile].sort(),
		);
	});
});

describe("runMigrations — the backup of a migration no start has read yet", () => {
	it("is named by every later run until it is forgotten", async () => {
		const file = dbFile();
		const next = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		const upgraded = await runMigrations({ databaseFile: file, migrationsDir: next });
		expect(upgraded.unprovenBackup).toBe(upgraded.backupFile);

		const again = await runMigrations({ databaseFile: file, migrationsDir: next });
		expect(again.backupFile).toBeNull();
		expect(again.unprovenBackup).toBe(upgraded.backupFile);

		await forgetUnproven(file);
		expect((await runMigrations({ databaseFile: file, migrationsDir: next })).unprovenBackup).toBeNull();
	});

	it("is still named after a later migration fails and leaves the database at that one", async () => {
		const file = dbFile();
		const next = lineage([BASE, ADD_SHADE]);
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		const upgraded = await runMigrations({ databaseFile: file, migrationsDir: next });
		// Its name ends like the other's after the last hyphen.
		await expect(
			runMigrations({ databaseFile: file, migrationsDir: lineage([BASE, ADD_SHADE, BROKEN_SHADE]) }),
		).rejects.toThrow('near "THIS": syntax error');

		const again = await runMigrations({ databaseFile: file, migrationsDir: next });
		expect(again.unprovenBackup).toBe(upgraded.backupFile);
	});

	it("is none once its file is gone", async () => {
		const file = dbFile();
		const next = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		const upgraded = await runMigrations({ databaseFile: file, migrationsDir: next });
		rmSync(upgraded.backupFile as string);

		expect((await runMigrations({ databaseFile: file, migrationsDir: next })).unprovenBackup).toBeNull();
	});

	it("stops the start when its record can't be read, rather than counting as none", async () => {
		const file = dbFile();
		const next = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: next });
		// Reading a folder fails on every platform, whoever runs the test.
		mkdirSync(`${file}.unproven`);

		await expect(runMigrations({ databaseFile: file, migrationsDir: next })).rejects.toMatchObject({ code: "EISDIR" });
	});

	it("is not used for a database that went back to before that migration", async () => {
		const file = dbFile();
		const old = lineage([BASE]);
		const next = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: old });
		const upgraded = await runMigrations({ databaseFile: file, migrationsDir: next });
		await stageRestore(file, upgraded.backupFile as string);

		expect((await runMigrations({ databaseFile: file, migrationsDir: old })).unprovenBackup).toBeNull();
	});

	it("survives a run that read the database just before another process migrated it", async () => {
		const file = dbFile();
		const old = lineage([BASE]);
		await runMigrations({ databaseFile: file, migrationsDir: old });
		// The other process has recorded its backup and not committed yet, so this run still finds the old schema.
		const backups = join(scratch, "backups");
		mkdirSync(backups, { recursive: true });
		const backup = join(backups, `prismalens.${BASE}-${ADD_COLOUR}.1.db`);
		copyFileSync(file, backup);
		await recordUnproven(file, backup);
		expect((await runMigrations({ databaseFile: file, migrationsDir: old })).unprovenBackup).toBeNull();

		expect(await unprovenBackup(file, ADD_COLOUR)).toBe(backup);
	});

	it("is not one a deleted database left behind", async () => {
		const file = dbFile();
		const next = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		await runMigrations({ databaseFile: file, migrationsDir: next });
		rmSync(file);

		await runMigrations({ databaseFile: file, migrationsDir: next });

		expect((await runMigrations({ databaseFile: file, migrationsDir: next })).unprovenBackup).toBeNull();
	});
});

describe("runMigrations — refuses incompatible histories", () => {
	it("hard-stops on version skew rather than partially applying", async () => {
		const file = dbFile();
		await runMigrations({
			databaseFile: file,
			migrationsDir: lineage([BASE, ADD_COLOUR]),
		});
		const before = readLedger(file);

		// An older build: it ships BASE only, but the database records more.
		await expect(
			runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) }),
		).rejects.toMatchObject({
			name: "MigrationError",
			code: "version-skew",
		});

		expect(readLedger(file)).toEqual(before);
		expect(backupsIn(scratch)).toEqual([]);
	});

	it("tells a native copy's user to upgrade the way they installed it, and a script install to use `pl upgrade`, naming the unknown migration", async () => {
		const file = dbFile();
		await runMigrations({
			databaseFile: file,
			migrationsDir: lineage([BASE, ADD_COLOUR]),
		});

		const error = await runMigrations({
			databaseFile: file,
			migrationsDir: lineage([BASE]),
		}).then(
			() => {
				throw new Error("expected runMigrations to reject");
			},
			(e: unknown) => e as MigrationError,
		);

		expect(error).toBeInstanceOf(MigrationError);
		expect(error.message).toBe(
			`The database at ${file} was written by a newer PrismaLens: it records a migration this build does not ship (${ADD_COLOUR}). ` +
				`Nothing was applied. Upgrade this copy the way you installed it (\`pl upgrade\` for a script install), restore the backup the newer version made in ${join(scratch, "backups")} before migrating, or point PRISMALENS_HOME at a different directory to start fresh.`,
		);
	});

	it.each([
		[PRE_RELEASE_INIT, "0.5.0"],
		[RELEASE_05_INIT, "0.6.0"],
		["20261212000000_baseline_060", "0.6.0"],
	])("refuses legacy ledger %s with the %s recovery message and leaves the database untouched", async (legacyInit, version) => {
		const file = dbFile();
		await runMigrations({ databaseFile: file, migrationsDir: lineage([legacyInit]) });
		const before = readFileSync(file);

		await expect(
			runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) }),
		).rejects.toMatchObject({
			name: "MigrationError",
			code: "pre-release-database",
			message: `The database at ${file} was created by a PrismaLens version before ${version}, whose migration history was replaced at ${version}. Nothing was applied. Those versions are deprecated and their databases do not upgrade: move the file aside, or point PRISMALENS_HOME at a different directory to start fresh.`,
		});
		expect(readFileSync(file)).toEqual(before);
		expect(backupsIn(scratch)).toEqual([]);
	});

	it("hard-stops when a shipped migration's SQL no longer matches what was applied", async () => {
		const file = dbFile();
		const migrationsDir = lineage([BASE]);
		await runMigrations({ databaseFile: file, migrationsDir });
		const before = readLedger(file);

		// A squashed / edited history — the exact thing the retired dev-phase
		// rule used to produce.
		writeFileSync(
			join(migrationsDir, BASE, "migration.sql"),
			`${FIXTURE_SQL[BASE]}-- edited\n`,
		);

		await expect(
			runMigrations({ databaseFile: file, migrationsDir }),
		).rejects.toMatchObject({
			name: "MigrationError",
			code: "checksum-mismatch",
		});
		expect(readLedger(file)).toEqual(before);
	});

	it("tells the operator how to recover, and never to delete the database", async () => {
		const file = dbFile();
		const migrationsDir = lineage([BASE]);
		await runMigrations({ databaseFile: file, migrationsDir });
		const recorded = readLedger(file)[0].checksum;

		writeFileSync(
			join(migrationsDir, BASE, "migration.sql"),
			`${FIXTURE_SQL[BASE]}-- edited\n`,
		);
		const expected = sha256OfFile(join(migrationsDir, BASE, "migration.sql"));

		const error = await runMigrations({ databaseFile: file, migrationsDir }).then(
			() => {
				throw new Error("expected runMigrations to reject");
			},
			(e: unknown) => e as MigrationError,
		);
		expect(error.code).toBe("checksum-mismatch");

		// Both checksums, so the operator can identify the drift without tooling.
		expect(error.message).toContain(recorded);
		expect(error.message).toContain(expected);
		// The in-place repair, spelled out as runnable SQL.
		expect(error.message).toContain(
			`UPDATE "_prisma_migrations" SET checksum = '${expected}' WHERE migration_name = '${BASE}';`,
		);
		// …and the caveat that makes that SQL safe to hand out: re-pointing the
		// ledger alone hides the error and leaves the schema wrong.
		expect(error.message).toMatch(/WITHOUT applying the missing DDL/);
		// Deleting the database is an operator's obvious guess and would destroy
		// real incident history. The message must actively steer away from it.
		expect(error.message).toMatch(/DO NOT delete the database/);
	});

	it("hard-stops when a previous run left a migration unfinished", async () => {
		const file = dbFile();
		const migrationsDir = lineage([BASE, ADD_COLOUR]);
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });

		const db = new Database(file);
		db.prepare(
			`INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count") VALUES (?, ?, NULL, ?, NULL, NULL, ?, 0)`,
		).run("stuck", sha256OfFile(join(migrationsDir, ADD_COLOUR, "migration.sql")), ADD_COLOUR, Date.now());
		db.close();

		await expect(
			runMigrations({ databaseFile: file, migrationsDir }),
		).rejects.toMatchObject({
			name: "MigrationError",
			code: "incomplete-migration",
		});
	});

	it("rolls the whole pass back when a migration fails mid-script", async () => {
		const file = dbFile();
		await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE]) });
		const before = readLedger(file);

		await expect(
			runMigrations({
				databaseFile: file,
				migrationsDir: lineage([BASE, ADD_COLOUR, BROKEN]),
			}),
		).rejects.toThrow();

		// Neither the good migration that ran before the bad one, nor the bad
		// migration's first (valid) statement, survives.
		expect(readLedger(file)).toEqual(before);
		expect(tableNames(file)).not.toContain("gadget");
		const db = new Database(file, { readonly: true });
		const cols = (
			db.prepare(`PRAGMA table_info("widget")`).all() as { name: string }[]
		).map((c) => c.name);
		db.close();
		expect(cols).toEqual(["id", "name"]);
	});

	it("hard-stops when a later migration is recorded without its predecessor", async () => {
		const file = dbFile();
		const migrationsDir = lineage([BASE, ADD_COLOUR]);
		// Bootstrap a ledger, then remove BASE's row: the database now claims
		// ADD_COLOUR ran without BASE. Applying BASE on top would run an older
		// migration after a newer one.
		await runMigrations({ databaseFile: file, migrationsDir });
		const db = new Database(file);
		db.prepare(`DELETE FROM "_prisma_migrations" WHERE "migration_name" = ?`).run(
			BASE,
		);
		db.close();
		const before = readLedger(file);

		await expect(
			runMigrations({ databaseFile: file, migrationsDir }),
		).rejects.toMatchObject({
			name: "MigrationError",
			code: "history-gap",
		});

		expect(readLedger(file)).toEqual(before);
		expect(backupsIn(scratch)).toEqual([]);
	});

	it("throws when the build ships no migrations at all", async () => {
		await expect(
			runMigrations({ databaseFile: dbFile(), migrationsDir: lineage([]) }),
		).rejects.toMatchObject({ code: "no-migrations" });
	});
});

describe("runMigrations — concurrency", () => {
	/** An upgraded database with the old one staged to go back over it. */
	async function restoreDue(): Promise<{ file: string; old: string }> {
		mkdirSync(join(scratch, "data"));
		const file = dbFile(join("data", "prismalens.db"));
		const old = lineage([BASE]);
		await runMigrations({ databaseFile: file, migrationsDir: old });
		const upgraded = await runMigrations({ databaseFile: file, migrationsDir: lineage([BASE, ADD_COLOUR]) });
		await stageRestore(file, upgraded.backupFile as string);
		return { file, old };
	}

	it("runs that find the same staged restore at once all succeed on the restored database, and free the workspace", async () => {
		const { file, old } = await restoreDue();
		const run = () => runMigrations({ databaseFile: file, migrationsDir: old });
		const results = await Promise.all(Array.from({ length: 8 }, run)); // two rarely meet at the rename
		expect(results.map((r) => r.alreadyApplied)).toEqual(Array(8).fill([BASE]));
		expect(readLedger(file).map((row) => row.migration_name)).toEqual([BASE]);
		expect(existsSync(stagedRestore(file))).toBe(false);
		expect(existsSync(join(scratch, WORKSPACE_LOCK_FILE))).toBe(false);
	});

	it("leaves a staged restore to the process that holds the workspace", async () => {
		const { file, old } = await restoreDue();
		mkdirSync(join(scratch, "run"), { recursive: true });
		writeFileSync(
			join(scratch, WORKSPACE_LOCK_FILE),
			JSON.stringify({ pid: process.ppid, port: 3999, startedAt: "2026-01-01T00:00:00.000Z" }),
		);
		await expect(runMigrations({ databaseFile: file, migrationsDir: old })).rejects.toMatchObject({
			name: "WorkspaceLockedError",
		});
		expect(readLedger(file).map((row) => row.migration_name)).toEqual([BASE, ADD_COLOUR]);
		expect(existsSync(stagedRestore(file))).toBe(true);
	});

	it("lets exactly one of two concurrent runs apply, and the other no-ops", async () => {
		const migrationsDir = lineage([BASE, ADD_COLOUR]);
		const file = dbFile();

		// busyTimeoutMs 0 makes the loser fail fast instead of blocking this
		// single-threaded test; it then retries into the post-commit no-op.
		const log: string[] = [];
		const [a, b] = await Promise.all([
			runMigrations({
				databaseFile: file,
				migrationsDir,
				busyTimeoutMs: 0,
				log: (m) => log.push(m),
			}),
			runMigrations({
				databaseFile: file,
				migrationsDir,
				busyTimeoutMs: 0,
				log: (m) => log.push(m),
			}),
		]);

		const applied = [a, b].filter((r) => r.status === "applied");
		expect(applied).toHaveLength(1);
		expect(applied[0].applied).toEqual([BASE, ADD_COLOUR]);

		// The loser must have lost the write lock and re-read the ledger while
		// holding it — not merely arrived after the winner had finished. Without
		// this the test would still pass if the runs never actually overlapped.
		expect(log).toContain(
			"Another process applied the pending migrations first; nothing to do.",
		);

		// One ledger row per migration — no duplicates from the losing run.
		expect(readLedger(file).map((r) => r.migration_name)).toEqual([
			BASE,
			ADD_COLOUR,
		]);
	});
});

describe("runMigrations — default database location", () => {
	it("resolves the app-data file from PRISMALENS_HOME, never the home directory", async () => {
		const previous = process.env.PRISMALENS_HOME;
		process.env.PRISMALENS_HOME = join(scratch, "workspace");
		try {
			expect(defaultDatabaseFile()).toBe(
				join(scratch, "workspace", "data", "prismalens.db"),
			);

			// No `databaseFile` passed: the default has to land inside the
			// workspace override, not in ~/.prismalens.
			const result = await runMigrations({
				migrationsDir: lineage([BASE]),
			});

			expect(result.databaseFile).toBe(
				join(scratch, "workspace", "data", "prismalens.db"),
			);
			expect(existsSync(result.databaseFile)).toBe(true);
		} finally {
			if (previous === undefined) delete process.env.PRISMALENS_HOME;
			else process.env.PRISMALENS_HOME = previous;
		}
	});
});
