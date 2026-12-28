// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a start does alone, before any service exists: takes the home, and commits an update to it
 * only once this version has read the migrated database.
 */

import * as Effect from "effect/Effect";
import { wait } from "../agents/engine/wait.js";
import { commitUpdate, pendingUpdate } from "../cli/upgrade-trial.js";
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
	let committed: boolean;
	try {
		if (backupFile || pendingUpdate(home, version)) await readEveryTable();
		// Before the commit: past it people write here, and nothing may go back to the backup.
		if (backupFile) await forgetUnproven(defaultDatabaseFile());
		committed = commitUpdate(home, version);
	} catch (error) {
		await prisma.$disconnect();
		if (backupFile) await restore(backupFile);
		throw error;
	}
	try {
		markWorkspaceStarted();
	} catch {
		// The home is committed; a launcher that waits only waits longer.
	}
	return committed || backupFile !== null;
}

/** The backup is the database again, so it goes: a service that keeps failing would leave one per start. */
async function restore(backupFile: string): Promise<void> {
	const databaseFile = defaultDatabaseFile();
	await stageRestore(databaseFile, backupFile);
	await completePendingRestore(databaseFile);
	await rm(backupFile, { force: true });
}
