// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "../host/logger/index.js";
import { HttpServerHost, newServer } from "../transport/http/server-host.js";
import { buildControllers } from "./wiring/controllers.js";
import { type Hooks, ORDER } from "./wiring/order.js";
import { buildServices, type Services } from "./wiring/services.js";

export type RunningServices = Services & { controllers: readonly object[] };

export interface Runtime {
	services: RunningServices;
	/**
	 * Stops the services, then the server, then the database. A stop that fails keeps none of the
	 * rest from running: they are all reported in one AggregateError. A second call joins the first.
	 */
	close(): Promise<void>;
}

/**
 * Opens the database and starts every service over it; the caller fills the server and listens.
 * A failure, or `signal` between two services, stops the ones already begun before it throws.
 */
export async function startRuntime(signal?: AbortSignal): Promise<Runtime> {
	const built = buildServices(new HttpServerHost(await newServer()));
	// Before any start: dispatch composes a held message through a controller's hook.
	const services = { ...built, controllers: buildControllers(built) };
	const begun: Hooks[] = [];
	let closing: Promise<void> | undefined;
	const close = () => {
		closing ??= stop(services, begun);
		return closing;
	};
	try {
		await services.prisma.onModuleInit();
		for (const name of ORDER) {
			signal?.throwIfAborted();
			const service: Hooks = services[name];
			begun.push(service);
			await service.onModuleInit?.();
		}
		for (const service of begun) {
			signal?.throwIfAborted();
			await service.onApplicationBootstrap?.();
		}
	} catch (error) {
		// Only a warning: `pl upgrade` quotes the last error a version printed, which is why it failed.
		await close().catch((failed: unknown) => {
			for (const line of failureLines(failed))
				new Logger({ context: "Bootstrap" }).warn(line);
		});
		throw error;
	}
	return { services, close };
}

async function stop(
	{ http, prisma }: Services,
	begun: readonly Hooks[],
): Promise<void> {
	const failures: unknown[] = [];
	const attempt = async (step: () => unknown) => {
		try {
			await step();
		} catch (error) {
			failures.push(error);
		}
	};
	const last = begun.toReversed();
	for (const s of last) await attempt(() => s.onModuleDestroy?.());
	for (const s of last) await attempt(() => s.beforeApplicationShutdown?.());
	await attempt(() => http.close());
	for (const s of last) await attempt(() => s.onApplicationShutdown?.());
	await attempt(() => prisma.onApplicationShutdown());
	if (failures.length > 0)
		throw new AggregateError(failures, "Shutdown failed");
}

/** One line for each thing that failed as {@link Runtime.close} ran. */
export const failureLines = (error: unknown): string[] =>
	(error instanceof AggregateError ? error.errors : [error]).map(
		(e) => `Shutdown failed: ${e instanceof Error ? e.message : String(e)}`,
	);
