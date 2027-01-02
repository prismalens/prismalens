// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import { rm } from "../../host/config/held-files.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import { prisma } from "../client.js";
import { PrismaClient } from "../generated/client.js";
import { resolveMigrationsDir, runMigrations } from "../migrator/index.js";
import { SqliteWorkerAdapter } from "../sqlite-worker-adapter.js";
import type { Clients } from "./work.js";

/** The process's database: its one client, and the live change stream its committed writes reach. */
export const runtimeClients: Clients = {
	client: prisma,
	note: (...write) => liveChanges.noteWrite(...write),
};

/** What `Database` runs on. Nothing outside the store and its tests reaches for it. */
export class DatabaseClients extends Context.Service<
	DatabaseClients,
	Clients
>()("prismalens/store/internal/DatabaseClients") {
	static readonly layer = Layer.succeed(DatabaseClients, runtimeClients);

	/**
	 * A real SQLite file of its own with every migration applied, in a temp folder: the same worker,
	 * WAL and read connection as the running app, none of which a database in memory has.
	 * `timeout` is how long a statement waits for another connection's lock.
	 */
	static readonly layerTest = (timeout = 5_000) =>
		Layer.effect(
			DatabaseClients,
			Effect.acquireRelease(
				Effect.promise(async () => {
					const folder = await mkdtemp(
						join(process.env.PRISMALENS_HOME ?? tmpdir(), "store-"),
					);
					const databaseFile = join(folder, "prismalens.db");
					await runMigrations({
						databaseFile,
						migrationsDir: resolveMigrationsDir(),
					});
					const client = new PrismaClient({
						adapter: new SqliteWorkerAdapter({
							url: `file:${databaseFile}`,
							readonly: false,
							fileMustExist: true,
							timeout,
							readers: 1,
						}),
					});
					return { client, folder };
				}),
				({ client, folder }) =>
					Effect.promise(async () => {
						await client.$disconnect();
						await rm(folder, { recursive: true, force: true });
					}),
			).pipe(
				Effect.map(({ client }) => ({ client, note: runtimeClients.note })),
			),
		);
}
