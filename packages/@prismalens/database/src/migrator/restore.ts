// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Puts a backup back over the database so that a crash at any point leaves one whole database.
 * The backup is copied beside it first; the copy's final name is the record that a restore is
 * due, and `runMigrations` finishes one before it reads the database.
 */

import type { Stats } from "node:fs";
import { chmod, copyFile, open, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { rename, rm } from "@prismalens/config/held-files";
import Database from "better-sqlite3";

/** Present while a restore was committed and hasn't finished. */
export const stagedRestore = (databaseFile: string): string =>
	`${databaseFile}.restore`;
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

async function fsyncPath(path: string, flags: "r" | "r+"): Promise<void> {
	const file = await open(path, flags);
	try {
		await file.sync();
	} finally {
		await file.close();
	}
}

/** Makes a rename durable. Windows can't open a folder to sync it. */
async function fsyncFolderOf(file: string): Promise<void> {
	if (process.platform !== "win32") await fsyncPath(dirname(file), "r");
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
	} catch (error) {
		await rm(tmp, { recursive: true, force: true });
		throw error;
	}
	await fsyncFolderOf(databaseFile);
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

/**
 * Finishes a committed restore; false when none was due. The caller holds the workspace lock.
 * Rejects when another process still has the database open: the restore stays due.
 */
export async function completePendingRestore(
	databaseFile: string,
): Promise<boolean> {
	if (!(await statIfPresent(stagedRestore(databaseFile)))) return false;
	await closeOut(databaseFile);
	await rename(stagedRestore(databaseFile), databaseFile);
	await fsyncFolderOf(databaseFile);
	return true;
}
