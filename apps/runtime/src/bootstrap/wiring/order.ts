// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Services } from "./services.js";

/** One service after another, all before the port opens. A failure ends the start. */
export async function startServices(s: Services): Promise<void> {
	await s.runtimeLifecycle.onModuleInit();
	await s.dispatch.onModuleInit();
	await s.inbox.onModuleInit();
	await s.sessions.onModuleInit();
	await s.agentInstalls.onModuleInit();
	await s.images.onModuleInit();
	await s.integrations.onModuleInit();
	await s.tokenRefresh.onModuleInit();
	await s.update.onModuleInit();
	await s.toolAsks.onModuleInit();
	await s.runWorkspaces.onModuleInit();
	await s.cron.onModuleInit();
	await s.remoteBranches.onModuleInit();
	await s.pullRequests.onModuleInit();
	await s.threadLifecycle.onModuleInit();
	await s.repositories.onModuleInit();
	await s.prSubscriptions.onModuleInit();
	await s.threadBatch.onModuleInit();
	await s.treeGateway.onModuleInit();
	await s.threadTools.onModuleInit();

	// Each of these may use what the ones above made ready.
	await s.previews.onApplicationBootstrap();
	await s.telemetry.onApplicationBootstrap();
	await s.runtimeLifecycle.onApplicationBootstrap();
	await s.harness.onApplicationBootstrap();
	await s.priceRefresh.onApplicationBootstrap();
	await s.harnessRefresh.onApplicationBootstrap();
	await s.drafts.onApplicationBootstrap();
	await s.threadCommands.onApplicationBootstrap();
	await s.schedules.onApplicationBootstrap();
	await s.proposals.onApplicationBootstrap();
	await s.threadTree.onApplicationBootstrap();
	await s.browser.onApplicationBootstrap();
	await s.push.onApplicationBootstrap();
	await s.attention.onApplicationBootstrap();
}

/** What ends each service, in the order it is called: after the server, before the database. */
export const stopsOf = (s: Services): (() => unknown)[] => [
	() => s.browser.onModuleDestroy(),
	() => s.desktopBrowser.onModuleDestroy(),
	() => s.threadTree.onModuleDestroy(),
	() => s.threadBatch.onModuleDestroy(),
	() => s.threadContext.onModuleDestroy(),
	() => s.prSubscriptions.onModuleDestroy(),
	() => s.threadLifecycle.onModuleDestroy(),
	() => s.remoteBranches.onModuleDestroy(),
	() => s.schedules.onModuleDestroy(),
	() => s.cron.onModuleDestroy(),
	() => s.runWorkspaces.onModuleDestroy(),
	() => s.streamRelay.onModuleDestroy(),
	() => s.threadCommands.onModuleDestroy(),
	() => s.drafts.onModuleDestroy(),
	() => s.update.onModuleDestroy(),
	() => s.tokenRefresh.onModuleDestroy(),
	() => s.integrations.onModuleDestroy(),
	() => s.harnessRefresh.onModuleDestroy(),
	() => s.priceRefresh.onModuleDestroy(),
	() => s.telemetry.onModuleDestroy(),

	() => s.attention.beforeApplicationShutdown(),
	() => s.dispatch.beforeApplicationShutdown(),
	() => s.runtimeLifecycle.beforeApplicationShutdown(),

	() => s.push.onApplicationShutdown(),
	() => s.outsideApps.onApplicationShutdown(),
	() => s.terminal.onApplicationShutdown(),
	() => s.harness.onApplicationShutdown(),
];
