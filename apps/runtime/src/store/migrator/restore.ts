// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Puts a backup back over the database so that a crash at any point leaves one whole database.
 * The backup is copied beside it first; the copy's final name is the record that a restore is
 * due, and `runMigrations` finishes one before it reads the database.
 */

import type { Stats } from "node:fs";
import {
	chmod,
	copyFile,
	open,
	readFile,
	stat,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";
import { rename, rm } from "../../host/config/held-files.js";
import {
	acquireWorkspaceLock,
	readWorkspaceLock,
} from "../../host/config/index.js";

/** Present while a restore was committed and hasn't finished. */
export const stagedRestore = (databaseFile: string): string =>
	`${databaseFile}.restore`;
/** Names, one a line, the backups of the migrations that no start has read the database after yet. */
const unprovenRecord = (databaseFile: string): string =>
	`${databaseFile}.unproven`;
const HELD_TIMEOUT_MS = 5_000;

/** Null only when there is no such file; any other failure to read it is thrown. */
async function statIfPresent(path: string): Promise<Stats | null> {
	try {
		return await stat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

async function unprovenNames(databaseFile: string): Promise<string[]> {
	try {
		const text = await readFile(unprovenRecord(databaseFile), "utf8");
		return text.split("\n").filter(Boolean);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

/** The migration that the backup `name` was made for, hyphens and all: `prismalens.<from>-<to>.<time>.db`. */
const migrationOf = (name: string): string | undefined =>
	/-(\d{14}_.+)\.\d+\.db$/.exec(name)?.[1];

async function fsyncPath(path: string, flags: "r" | "r+"): Promise<void> {
	const file = await open(path, flags);
	try {
		await file.sync();
	} finally {
		await file.close();
	}
}

/** Makes a rename durable. Windows can't open a folder to sync it. */
export async function fsyncFolderOf(file: string): Promise<void> {
	if (process.platform !== "win32") await fsyncPath(dirname(file), "r");
}

/**
 * Written before the migration commits, so a start cut short after it still knows the way back.
 * An earlier migration's backup stays named: this one may fail, and leave the database at that one.
 */
export async function recordUnproven(
	databaseFile: string,
	backupFile: string,
): Promise<void> {
	const record = unprovenRecord(databaseFile);
	const name = basename(backupFile);
	const others = (await unprovenNames(databaseFile)).filter(
		(other) => migrationOf(other) !== migrationOf(name),
	);
	await writeFile(`${record}.tmp`, [...others, name].join("\n"));
	await fsyncPath(`${record}.tmp`, "r+");
	await rename(`${record}.tmp`, record);
	await fsyncFolderOf(record);
}

/**
 * The backup from before a migration that ended in `latest` and that no start has proven, or null.
 * A record of any other migration is out of date, and stays: another process may just have
 * written it for the migration it is about to commit.
 */
export async function unprovenBackup(
	databaseFile: string,
	latest: string | undefined,
): Promise<string | null> {
	const name = (await unprovenNames(databaseFile)).find(
		(each) => latest && each.includes(`-${latest}.`),
	);
	if (!name) return null;
	const backupFile = join(dirname(databaseFile), "backups", name);
	return (await statIfPresent(backupFile)) ? backupFile : null;
}

/** This version read the migrated database: from here on it is the one to keep. */
export async function forgetUnproven(databaseFile: string): Promise<void> {
	const record = unprovenRecord(databaseFile);
	await rm(record, { force: true });
	// A crash that brought it back would offer the old backup for a database written to since.
	await fsyncFolderOf(record);
}

/** Commits to restoring `backupFile`; until this resolves, the database is untouched and stays in use. */
export async function stageRestore(
	databaseFile: string,
	backupFile: string,
): Promise<void> {
	const tmp = `${stagedRestore(databaseFile)}.tmp`;
	try {
		await copyFile(backupFile, tmp);
		const live = await statIfPresent(databaseFile);
		if (live) await chmod(tmp, live.mode & 0o777);
		await fsyncPath(tmp, "r+");
		await rename(tmp, stagedRestore(databaseFile));
		await fsyncFolderOf(databaseFile);
	} catch (error) {
		// A failed call leaves no restore due: the caller goes on with the database as it is.
		await rm(stagedRestore(databaseFile), { force: true });
		await rm(tmp, { recursive: true, force: true });
		// The first failure is the one to report.
		await fsyncFolderOf(databaseFile).catch(() => {});
		throw error;
	}
}

/**
 * Folds the `-wal` into the database and drops it, so the rename replaces everything there is.
 * SQLite refuses to leave WAL mode while another connection is open, so this also proves the
 * file is free; a file SQLite can't read has nothing worth folding.
 */
async function closeOut(databaseFile: string): Promise<void> {
	if (await statIfPresent(databaseFile)) {
		const db = new Database(databaseFile, { timeout: HELD_TIMEOUT_MS });
		try {
			db.pragma("journal_mode = DELETE");
		} catch (error) {
			const code = (error as { code?: string }).code ?? "";
			if (!/^SQLITE_(NOTADB|CORRUPT)/.test(code)) throw error;
		} finally {
			db.close();
		}
	}
	for (const side of ["-wal", "-shm", "-journal"])
		await rm(`${databaseFile}${side}`, { force: true });
}

const finishing = new Map<string, Promise<boolean>>();

/**
 * Finishes a committed restore; false when none was due. Callers in this process share one run,
 * under the workspace lock. Rejects while another process has the lock or the database: it stays due.
 */
export function completePendingRestore(databaseFile: string): Promise<boolean> {
	const running = finishing.get(databaseFile);
	if (running) return running;
	const run = finishRestore(databaseFile).finally(() =>
		finishing.delete(databaseFile),
	);
	finishing.set(databaseFile, run);
	return run;
}

async function finishRestore(databaseFile: string): Promise<boolean> {
	if (!(await statIfPresent(stagedRestore(databaseFile)))) return false;
	// `H/data/prismalens.db`: the lock belongs to the home, two levels up.
	const home = dirname(dirname(databaseFile));
	const held = readWorkspaceLock(home)?.pid === process.pid;
	const release = held
		? null
		: acquireWorkspaceLock(home, { port: 0, starting: true });
	try {
		// The process that had the lock may have finished it.
		if (!(await statIfPresent(stagedRestore(databaseFile)))) return false;
		await closeOut(databaseFile);
		await rename(stagedRestore(databaseFile), databaseFile);
		await fsyncFolderOf(databaseFile);
		return true;
	} finally {
		release?.();
	}
}
