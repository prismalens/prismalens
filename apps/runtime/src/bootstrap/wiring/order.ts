// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { Services } from "./services.js";

/** A service that still starts and stops by hooks. */
const hooked = (start: () => unknown, stop: () => unknown = () => {}): Runs =>
	Effect.asVoid(
		Effect.acquireRelease(
			Effect.promise(async () => {
				await start();
			}),
			() =>
				Effect.promise(async () => {
					await stop();
				}),
		),
	);

type Runs = Effect.Effect<void, never, Scope.Scope>;

/** One after another, before the port opens; closing the scope ends them in reverse, before the database closes. */
const inOrder = (s: Services): Runs[] => [
	// These end last: the runs dispatch stops still use them.
	hooked(
		() => {},
		() => s.harness.onApplicationShutdown(),
	),
	hooked(
		() => {},
		() => s.terminal.onApplicationShutdown(),
	),
	hooked(
		() => {},
		() => s.outsideApps.onApplicationShutdown(),
	),
	hooked(
		() => s.runtimeLifecycle.onModuleInit(),
		() => s.runtimeLifecycle.beforeApplicationShutdown(),
	),
	hooked(
		() => s.dispatch.onModuleInit(),
		() => s.dispatch.beforeApplicationShutdown(),
	),
	hooked(() => s.inbox.onModuleInit()),
	hooked(() => s.sessions.onModuleInit()),
	hooked(() => s.agentInstalls.onModuleInit()),
	hooked(() => s.images.onModuleInit()),
	hooked(
		() => s.integrations.onModuleInit(),
		() => s.integrations.onModuleDestroy(),
	),
	hooked(
		() => s.tokenRefresh.onModuleInit(),
		() => s.tokenRefresh.onModuleDestroy(),
	),
	hooked(
		() => s.update.onModuleInit(),
		() => s.update.onModuleDestroy(),
	),
	hooked(() => s.toolAsks.onModuleInit()),
	hooked(
		() => {},
		() => s.streamRelay.onModuleDestroy(),
	),
	hooked(
		() => s.runWorkspaces.onModuleInit(),
		() => s.runWorkspaces.onModuleDestroy(),
	),
	hooked(
		() => s.cron.onModuleInit(),
		() => s.cron.onModuleDestroy(),
	),
	hooked(
		() => s.remoteBranches.onModuleInit(),
		() => s.remoteBranches.onModuleDestroy(),
	),
	hooked(() => s.pullRequests.onModuleInit()),
	hooked(
		() => s.threadLifecycle.onModuleInit(),
		() => s.threadLifecycle.onModuleDestroy(),
	),
	hooked(() => s.repositories.onModuleInit()),
	hooked(
		() => s.prSubscriptions.onModuleInit(),
		() => s.prSubscriptions.onModuleDestroy(),
	),
	hooked(
		() => {},
		() => s.threadContext.onModuleDestroy(),
	),
	hooked(
		() => s.threadBatch.onModuleInit(),
		() => s.threadBatch.onModuleDestroy(),
	),
	hooked(() => s.treeGateway.onModuleInit()),
	hooked(() => s.threadTools.onModuleInit()),

	// Each of these may use what the ones above made ready.
	hooked(() => s.previews.onApplicationBootstrap()),
	hooked(
		() => s.telemetry.onApplicationBootstrap(),
		() => s.telemetry.onModuleDestroy(),
	),
	hooked(() => s.runtimeLifecycle.onApplicationBootstrap()),
	hooked(() => s.harness.onApplicationBootstrap()),
	hooked(
		() => s.priceRefresh.onApplicationBootstrap(),
		() => s.priceRefresh.onModuleDestroy(),
	),
	hooked(
		() => s.harnessRefresh.onApplicationBootstrap(),
		() => s.harnessRefresh.onModuleDestroy(),
	),
	hooked(
		() => s.drafts.onApplicationBootstrap(),
		() => s.drafts.onModuleDestroy(),
	),
	hooked(
		() => s.threadCommands.onApplicationBootstrap(),
		() => s.threadCommands.onModuleDestroy(),
	),
	hooked(
		() => s.schedules.onApplicationBootstrap(),
		() => s.schedules.onModuleDestroy(),
	),
	hooked(() => s.proposals.onApplicationBootstrap()),
	hooked(
		() => s.threadTree.onApplicationBootstrap(),
		() => s.threadTree.onModuleDestroy(),
	),
	hooked(
		() => {},
		() => s.desktopBrowser.onModuleDestroy(),
	),
	hooked(
		() => s.browser.onApplicationBootstrap(),
		() => s.browser.onModuleDestroy(),
	),
	hooked(
		() => s.push.onApplicationBootstrap(),
		() => s.push.onApplicationShutdown(),
	),
	hooked(
		() => s.attention.onApplicationBootstrap(),
		() => s.attention.beforeApplicationShutdown(),
	),
];

/** Every service, running until the scope closes. One that can't start ends the start. */
export const running = (s: Services): Runs =>
	Effect.forEach(inOrder(s), (service) => service, { discard: true });
