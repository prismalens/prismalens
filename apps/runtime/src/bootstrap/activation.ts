// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a start does alone, before any service exists: takes the home, and commits an update to it
 * only once this version has read the migrated database.
 */

import { stat } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { wait } from "../agents/engine/wait.js";
import {
	commitUpdate,
	pendingUpdate,
	recordRan,
} from "../cli/upgrade-trial.js";
import { rm } from "../host/config/held-files.js";
import {
	acquireWorkspaceLock,
	markWorkspaceStarted,
	WorkspaceLockedError,
} from "../host/config/index.js";
import { Prisma, prisma } from "../store/index.js";
import {
	completePendingRestore,
	defaultDatabaseFile,
	forgetUnproven,
	isWhole,
	stagedRestore,
	stageRestore,
} from "../store/migrator/index.js";

/** Reading who holds the lock can start PowerShell or ps. */
const LOCK_RETRY_MS = 1_000;

/** Takes the home's lock. Waits while its holder is still starting, since that one may fail and exit. */
export const takeWorkspace = (
	home: string,
	options: Parameters<typeof acquireWorkspaceLock>[1],
): Effect.Effect<void> =>
	Effect.gen(function* () {
		for (;;) {
			try {
				acquireWorkspaceLock(home, { ...options, starting: true });
				return;
			} catch (error) {
				if (!(error instanceof WorkspaceLockedError) || !error.owner?.starting)
					throw error;
			}
			yield* wait(LOCK_RETRY_MS);
		}
	});

/** Reads one row of every table, all its columns, through the client the services use. */
async function readEveryTable(): Promise<void> {
	const tables = prisma as unknown as Record<
		string,
		{ findFirst(): Promise<unknown> }
	>;
	for (const model of Object.values(Prisma.ModelName)) {
		const table = `${model.charAt(0).toLowerCase()}${model.slice(1)}`;
		await tables[table].findFirst();
	}
}

/** Where the data from before a failed update is: in place, in a copy at a path, or not known. */
export type DataLeft = "unchanged" | "unknown" | { copy: string };

/** What a failed update left, read from the disk: only a database that reads whole is unchanged. */
export async function dataLeft(): Promise<DataLeft> {
	const databaseFile = defaultDatabaseFile();
	const due = stagedRestore(databaseFile);
	const waits = await stat(due).then(
		() => true,
		() => false,
	);
	if (waits) return { copy: due };
	return isWhole(databaseFile) ? "unchanged" : "unknown";
}

/** The update can't go on, and what it did to the data is undone as `data` says. */
export class UpdateUndone extends Error {
	constructor(
		cause: unknown,
		readonly data: DataLeft,
	) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
	}
}

/**
 * Commits `version` to the home, or throws with the database from before its migration back in
 * place. `backupFile` is that migration's backup, null once a start has read what it made. True when this
 * start updated the home, so a later failure can say that the update stays.
 */
export async function activateUpdate(
	home: string,
	version: string,
	backupFile: string | null,
): Promise<boolean> {
	const updating = backupFile !== null || pendingUpdate(home, version) !== null;
	let committed: boolean;
	try {
		if (updating) await readEveryTable();
		// Before the commit: past it people write here, and nothing may go back to the backup.
		if (backupFile) await forgetUnproven(defaultDatabaseFile());
		committed = commitUpdate(home, version);
	} catch (error) {
		await prisma.$disconnect();
		if (!updating) throw error;
		throw new UpdateUndone(
			error,
			backupFile && !(await restore(backupFile))
				? { copy: backupFile }
				: await dataLeft(),
		);
	}
	try {
		markWorkspaceStarted();
		recordRan(home, version);
	} catch {
		// The home is committed; a launcher only waits longer, and a later update names no version to go back to.
	}
	return committed || backupFile !== null;
}

/**
 * True when the backup is the database again and reads whole. It goes then: a service that keeps
 * failing would leave one per start. A restore that fails here is due on the next start.
 */
async function restore(backupFile: string): Promise<boolean> {
	const databaseFile = defaultDatabaseFile();
	try {
		await stageRestore(databaseFile, backupFile);
		await completePendingRestore(databaseFile);
	} catch {
		return false;
	}
	if (!isWhole(databaseFile)) return false;
	await rm(backupFile, { force: true });
	return true;
}
