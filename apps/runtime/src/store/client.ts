// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ensureAppDataDir, getConfig } from "../host/config/index.js";
import { PrismaClient } from "./generated/client.js";
import { readOnly, SqliteReadPool } from "./sqlite-read-pool.js";
import { SqliteWorkerAdapter } from "./sqlite-worker-adapter.js";

const config = getConfig();

// Create application data directory if it doesn't exist
// This stores the SQLite database file and other application data
ensureAppDataDir();

const globalForPrisma = global as unknown as {
	prisma: PrismaClient;
	reading: PrismaClient;
	refusal: Error | undefined;
};

/**
 * Prisma reconnects on any query after a disconnect, so a late one would reopen SQLite.
 * Given a reason, every new connection fails with it; `undefined` allows them again.
 */
export function refuseConnections(reason: Error | undefined): void {
	globalForPrisma.refusal = reason;
}

const options = {
	url: config.PRISMALENS_DB_URL,
	readonly: config.PRISMALENS_DB_SQLITE_READONLY,
	fileMustExist: config.PRISMALENS_DB_SQLITE_FILE_MUST_EXIST,
	timeout: config.PRISMALENS_DB_SQLITE_TIMEOUT,
};

class RuntimeReadPool extends SqliteReadPool {
	override async connect() {
		if (globalForPrisma.refusal) throw globalForPrisma.refusal;
		return super.connect();
	}
}

/**
 * The client stores read on, over connections opened read-only: a read there never waits for
 * a write. Only `Database` and the bridge use it; it connects on its first read.
 */
export const reading =
	globalForPrisma.reading ||
	new PrismaClient({
		// Two, so one long read (a search through a thread's events) does not hold up the lists.
		adapter: new RuntimeReadPool(readOnly(options), 2),
	});

class RuntimeAdapter extends SqliteWorkerAdapter {
	override async connect() {
		if (globalForPrisma.refusal) throw globalForPrisma.refusal;
		const adapter = await super.connect();
		return {
			...adapter,
			// Read connections first: only one that can write removes the write-ahead log as the last to close.
			dispose: async () => {
				await reading.$disconnect();
				await adapter.dispose();
			},
		};
	}
}

export const prisma =
	globalForPrisma.prisma ||
	new PrismaClient({
		adapter: new RuntimeAdapter(options),
		// One connection serialises every transaction, and BEGIN IMMEDIATE waits out another process's
		// write lock: starting one may take the SQLite timeout and the queue ahead of it (#1417).
		// Never below Prisma's 2 s default, which also keeps a 0 timeout valid.
		transactionOptions: {
			maxWait: Math.max(2_000, config.PRISMALENS_DB_SQLITE_TIMEOUT * 3),
		},
	});

if (process.env.NODE_ENV !== "production") {
	globalForPrisma.prisma = prisma;
	globalForPrisma.reading = reading;
}
