// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Services } from "./services.js";

/** What a service may do as PrismaLens starts and stops. Each is awaited before the next one is called. */
export interface Hooks {
	onModuleInit?(): unknown;
	/** After every `onModuleInit`: it may use what those made ready. */
	onApplicationBootstrap?(): unknown;
	onModuleDestroy?(): unknown;
	/** After every `onModuleDestroy`, while the server still answers. */
	beforeApplicationShutdown?(): unknown;
	/** After the server has closed. The database closes next. */
	onApplicationShutdown?(): unknown;
}

/** Services start in this order and stop in reverse. The database is before and after all of them. */
export const ORDER = [
	"previews",
	"telemetry",
	"runtimeLifecycle",
	// Before dispatch, whose claimed jobs write to it while the rest still start.
	"streamRelay",
	"dispatch",
	"inbox",
	"sessions",
	"agentInstalls",
	"harness",
	"harnessRefresh",
	"images",
	"integrations",
	"tokenRefresh",
	"update",
	"drafts",
	"toolAsks",
	"runWorkspaces",
	"cron",
	"schedules",
	"remoteBranches",
	"pullRequests",
	"threadLifecycle",
	"prSubscriptions",
	"treeGateway",
	"threadTools",
	"proposals",
	"threadTree",
	"desktopBrowser",
	"browser",
	"terminal",
	"outsideApps",
	"push",
	"attention",
] as const satisfies readonly (keyof Services)[];

type AnyHook = {
	[H in keyof Hooks]-?: Record<H, () => unknown>;
}[keyof Hooks];
type Hooked = {
	[K in keyof Services]: Services[K] extends AnyHook ? K : never;
}[keyof Services];

// A type error here names a service with a hook that `ORDER` leaves out, so nothing would call it.
({}) satisfies Record<
	Exclude<Hooked, "prisma" | (typeof ORDER)[number]>,
	never
>;
