// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import { Logger } from "../host/logger/index.js";
import { closeDatabase, openDatabase } from "../store/index.js";
import { HttpServerHost, newServer } from "../transport/http/server-host.js";
import { buildControllers } from "./wiring/controllers.js";
import { startServices, stopsOf } from "./wiring/order.js";
import { buildServices, type Services } from "./wiring/services.js";

const openedDatabase = Effect.suspend(() => {
	const logger = new Logger({ context: "PrismaService" });
	return Effect.acquireRelease(
		Effect.promise(async () => {
			try {
				await openDatabase();
				logger.debug("Database connection established");
			} catch (error) {
				logger.error("Database connection failed!");
				logger.error('Run "pnpm db:init" to initialize the database');
				throw error;
			}
		}),
		() =>
			Effect.promise(async () => {
				await closeDatabase();
				logger.debug("Database connection closed");
			}),
	);
});

export type RunningServices = Services & { controllers: readonly object[] };

/** Uninterruptible: a stop that comes while they start closes every one of them. */
const startedServices = Effect.uninterruptible(
	Effect.gen(function* () {
		const services = yield* Effect.promise(
			async (): Promise<RunningServices> => {
				const built = buildServices(new HttpServerHost(await newServer()));
				// Before any start: dispatch composes a held message through a controller's hook.
				const controllers = buildControllers(built);
				await startServices(built);
				return { ...built, controllers };
			},
		);
		// A scope closes in reverse, and a stop that fails keeps none of the rest from running.
		for (const stop of stopsOf(services).reverse())
			yield* Effect.addFinalizer(() =>
				Effect.promise(async () => {
					await stop();
				}),
			);
		return services;
	}),
);

/**
 * The database, the services over it and their server, which `serveHttp` fills and the caller
 * listens on. Closing the scope closes the server, then the services, then the database.
 */
export const openServices = Effect.gen(function* () {
	yield* openedDatabase;
	const services = yield* startedServices;
	yield* Effect.addFinalizer(() => Effect.promise(() => services.http.close()));
	return services;
});
