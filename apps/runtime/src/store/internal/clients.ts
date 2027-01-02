// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import { rm } from "../../host/config/held-files.js";
import { Logger } from "../../host/logger/index.js";
import { LiveChanges, liveChanges } from "../../transport/live/live-changes.js";
import { prisma, reading } from "../client.js";
import { PrismaClient } from "../generated/client.js";
import { resolveMigrationsDir, runMigrations } from "../migrator/index.js";
import { readOnly, SqliteReadPool } from "../sqlite-read-pool.js";
import { SqliteWorkerAdapter } from "../sqlite-worker-adapter.js";
import type { Clients } from "./work.js";

const logger = new Logger({ context: "Store" });
const failed = (what: string, error: unknown) => logger.error(what, error);

/** The process's database: its two clients, and the live change stream its committed writes reach. */
export const runtimeClients: Clients = {
	writer: prisma,
	reader: reading,
	note: (...write) => liveChanges.noteCommitted(...write),
	held: () => liveChanges.held(),
	failed,
};

/** A migrated database file of its own in a new folder under the test home, and clients on it. */
async function openOwnDatabase(timeout: number) {
	const folder = await mkdtemp(
		join(process.env.PRISMALENS_HOME ?? tmpdir(), "store-"),
	);
	const databaseFile = join(folder, "prismalens.db");
	await runMigrations({ databaseFile, migrationsDir: resolveMigrationsDir() });
	const options = {
		url: `file:${databaseFile}`,
		readonly: false,
		fileMustExist: true,
		timeout,
	};
	const writer = new PrismaClient({
		adapter: new SqliteWorkerAdapter(options),
	});
	const reader = new PrismaClient({
		adapter: new SqliteReadPool(readOnly(options), 2),
	});
	await writer.$connect();
	return { writer, reader, folder };
}

async function closeOwnDatabase(own: {
	writer: PrismaClient;
	reader: PrismaClient;
	folder: string;
}) {
	await own.reader.$disconnect();
	await own.writer.$disconnect();
	await rm(own.folder, { recursive: true, force: true });
}

/** What `Database` runs on. Nothing outside the store and its tests reaches for it. */
export class DatabaseClients extends Context.Service<
	DatabaseClients,
	Clients & {
		/** The live change stream committed writes are noted on. */
		readonly changes: LiveChanges;
	}
>()("prismalens/store/internal/DatabaseClients") {
	static readonly layer = Layer.succeed(DatabaseClients, {
		...runtimeClients,
		changes: liveChanges,
	});

	/**
	 * A real SQLite file of its own with every migration applied, in a temp folder, and a live
	 * change stream of its own: the same worker, WAL and read connections as the running app.
	 * `timeout` is how long a statement waits for another connection's lock.
	 */
	static readonly layerTest = (timeout = 5_000) =>
		Layer.effect(
			DatabaseClients,
			Effect.acquireRelease(
				Effect.promise(() => openOwnDatabase(timeout)),
				(own) => Effect.promise(() => closeOwnDatabase(own)),
			).pipe(
				Effect.map(({ writer, reader }) => {
					const changes = new LiveChanges();
					return {
						writer,
						reader,
						note: (...write: Parameters<Clients["note"]>) =>
							changes.noteCommitted(...write),
						held: () => false,
						failed,
						changes,
					};
				}),
			),
		);
}
