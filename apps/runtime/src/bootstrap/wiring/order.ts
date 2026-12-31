// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { inOrder, type Lifetime } from "../../host/lifetime.js";
import type { Services } from "./services.js";

/** The services that have something to start or stop. */
type Living = {
	[K in keyof Services]: Services[K] extends { lifetime: Lifetime } ? K : never;
}[keyof Services];

/** What starts, one after another; a stop goes through it backwards. */
const ORDER = [
	"prisma",
	// Every service below may append; what they were promised ends before the database closes.
	"threadRuns",
	// These open later, and close once nothing they serve still runs.
	"outsideApps",
	"toolServers",
	"terminal",
	"http",
	"runtimeLifecycle",
	"streamRelay",
	(s: Services) => s.harness.checksEnd,
	(s: Services) => s.harnessRefresh.checksEnd,
	// It settles what the last run left behind, then claims jobs while the rest still start.
	"dispatch",
	"inbox",
	"sessions",
	"agentInstalls",
	"images",
	"integrations",
	"tokenRefresh",
	"update",
	"toolAsks",
	"runWorkspaces",
	"repositories",
	"cron",
	"remoteBranches",
	"pullRequests",
	"threadLifecycle",
	"prSubscriptions",
	"treeGateway",
	"threadTools",
	"previews",
	"telemetry",
	"harness",
	"harnessRefresh",
	"drafts",
	"schedules",
	"proposals",
	"threadTree",
	"desktopBrowser",
	"browser",
	"push",
	"attention",
] as const satisfies readonly (Living | ((services: Services) => Lifetime))[];

// A type error here names a service that `ORDER` leaves out, so nothing would start or stop it.
({}) satisfies Record<Exclude<Living, (typeof ORDER)[number]>, never>;

/** Every service's lifetime as one. */
export const lifetimeOf = (services: Services): Lifetime =>
	inOrder(
		...ORDER.map((step) =>
			typeof step === "function" ? step(services) : services[step].lifetime,
		),
	);
