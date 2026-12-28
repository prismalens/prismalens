// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { Services } from "./services.js";

type Lifetime = Effect.Effect<void, never, Scope.Scope>;

/** One after another, before the port opens; closing the scope ends them in reverse, before the database closes. */
const inOrder = (s: Services): Lifetime[] => [
	// These end last: the runs dispatch stops still use them.
	s.harness.lifetime,
	s.terminal.lifetime,
	s.outsideApps.lifetime,
	s.runtimeLifecycle.lifetime,
	s.dispatch.lifetime,
	s.inbox.lifetime,
	s.sessions.lifetime,
	s.agentInstalls.lifetime,
	s.images.lifetime,
	s.integrations.lifetime,
	s.tokenRefresh.lifetime,
	s.update.lifetime,
	s.toolAsks.lifetime,
	s.streamRelay.lifetime,
	s.runWorkspaces.lifetime,
	s.cron.lifetime,
	s.remoteBranches.lifetime,
	s.pullRequests.lifetime,
	s.threadLifecycle.lifetime,
	s.repositories.lifetime,
	s.prSubscriptions.lifetime,
	s.threadContext.lifetime,
	s.threadBatch.lifetime,
	s.treeGateway.lifetime,
	s.threadTools.lifetime,

	// Each of these may use what the ones above made ready.
	s.previews.lifetime,
	s.telemetry.lifetime,
	s.runtimeLifecycle.announced,
	s.harness.firstChecks,
	s.priceRefresh.lifetime,
	s.harnessRefresh.lifetime,
	s.drafts.lifetime,
	s.threadCommands.lifetime,
	s.schedules.lifetime,
	s.proposals.lifetime,
	s.threadTree.lifetime,
	s.desktopBrowser.lifetime,
	s.browser.lifetime,
	s.push.lifetime,
	s.attention.lifetime,
];

/** Every service, running until the scope closes. One that can't start ends the start. */
export const running = (s: Services): Lifetime =>
	Effect.forEach(inOrder(s), (service) => service, { discard: true });
