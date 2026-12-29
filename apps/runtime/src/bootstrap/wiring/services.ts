// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HttpServerHost } from "../../transport/http/server-host.js";
import { buildAgents } from "./agents.js";
import { buildHost } from "./host.js";
import { buildRuns, type Runs } from "./runs.js";
import { buildThreads, type Threads } from "./threads.js";

/** Every service, built once. Nothing here starts one: `order.ts` does. */
export function buildServices(http: HttpServerHost) {
	const host = buildHost(http);
	const agents = buildAgents(host);
	const runs: Runs = buildRuns(host, agents, {
		browser: () => threads.browser,
		watches: () => threads.threadWatches,
	});
	const threads: Threads = buildThreads(host, agents, runs);
	return { ...host, ...agents, ...runs, ...threads };
}

export type Services = ReturnType<typeof buildServices>;
