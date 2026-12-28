// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ensureAppDataDir, getConfig } from "../host/config/index.js";
import { PrismaClient } from "./generated/client.js";
import { SqliteWorkerAdapter } from "./sqlite-worker-adapter.js";

const config = getConfig();

// Create application data directory if it doesn't exist
// This stores the SQLite database file and other application data
ensureAppDataDir();

const globalForDatabase = global as unknown as {
	database?: ReturnType<typeof createDatabase>;
};

function createDatabase() {
	const adapter = new SqliteWorkerAdapter({
		url: config.PRISMALENS_DB_URL,
		readonly: config.PRISMALENS_DB_SQLITE_READONLY,
		fileMustExist: config.PRISMALENS_DB_SQLITE_FILE_MUST_EXIST,
		timeout: config.PRISMALENS_DB_SQLITE_TIMEOUT,
	});
	const prisma: PrismaClient = new PrismaClient({
		adapter,
		// One connection serialises every transaction, and BEGIN IMMEDIATE waits out another process's
		// write lock: starting one may take the SQLite timeout and the queue ahead of it (#1417).
		// Never below Prisma's 2 s default, which also keeps a 0 timeout valid.
		transactionOptions: {
			maxWait: Math.max(2_000, config.PRISMALENS_DB_SQLITE_TIMEOUT * 3),
		},
	});
	return { adapter, prisma };
}

const database = globalForDatabase.database ?? createDatabase();
if (process.env.NODE_ENV !== "production")
	globalForDatabase.database = database;

export const { prisma } = database;

/** Opens the database for the whole run, until {@link closeDatabase}. */
export async function openDatabase(): Promise<void> {
	database.adapter.ended = false;
	await prisma.$connect();
}

/** Closes it for good: Prisma would open it again for a late query, after the home's lock is gone. */
export async function closeDatabase(): Promise<void> {
	database.adapter.ended = true;
	await prisma.$disconnect();
}
