// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Running } from "../host/lifetime.js";
import { HttpServerHost, newServer } from "../transport/http/server-host.js";
import { buildControllers } from "./wiring/controllers.js";
import { lifetimeOf } from "./wiring/order.js";
import { buildServices, type Services } from "./wiring/services.js";

export type RunningServices = Services & { controllers: readonly object[] };

export interface Runtime {
	services: RunningServices;
	/**
	 * Opens the database and starts every service over it; the caller then fills the server and
	 * listens. A failure, or a `close` meanwhile, stops what began before it throws.
	 */
	start(): Promise<void>;
	/**
	 * Stops the services, then the server, then the database; at any time, and a second call joins
	 * the first. A stop that fails keeps none of the rest from running: `failureLines` names them all.
	 */
	close(): Promise<void>;
}

/** Builds every service. Nothing runs, and nothing needs closing, until `start`. */
export async function buildRuntime(): Promise<Runtime> {
	const built = buildServices(new HttpServerHost(await newServer()));
	// Before any start: dispatch composes a held message through a controller's hook.
	const services = { ...built, controllers: buildControllers(built) };
	const running = new Running(lifetimeOf(built));
	return {
		services,
		start: () => running.start(),
		close: () => running.stop(),
	};
}

/** One line for each thing that failed as {@link Runtime.close} ran. */
export const failureLines = (error: unknown): string[] =>
	(error instanceof AggregateError ? error.errors : [error]).map(
		(e) => `Shutdown failed: ${e instanceof Error ? e.message : String(e)}`,
	);
