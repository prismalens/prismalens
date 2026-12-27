// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NestFactory } from "@nestjs/core";
import * as Effect from "effect/Effect";
import { Logger } from "../host/logger/index.js";
import { closeDatabase, openDatabase } from "../store/index.js";
import { HttpServerHost } from "../transport/http/server-host.js";
import { AppModule } from "./app.module.js";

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

/**
 * The database, the services over it and their server, which `serveHttp` fills and the caller
 * listens on. Closing the scope closes the server, then the services, then the database.
 */
export const openServices = (
	options: Parameters<typeof NestFactory.createApplicationContext>[1],
) =>
	Effect.gen(function* () {
		yield* openedDatabase;
		const app = yield* Effect.acquireRelease(
			Effect.promise(() =>
				NestFactory.createApplicationContext(AppModule, options),
			),
			(services) => Effect.promise(() => services.close()),
		);
		const server = app.get(HttpServerHost);
		yield* Effect.addFinalizer(() => Effect.promise(() => server.close()));
		return app;
	});
