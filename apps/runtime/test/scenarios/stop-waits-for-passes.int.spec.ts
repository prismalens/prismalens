// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import { PR_WATCH_EVERY_MS } from "@prismalens/wire";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type HeldLoops, holdLoops } from "./support/held-loops.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 }); // each case holds its pass 2 s and boots once; 3x the slowest, at least 5 s (#1154)

type Pass = (...args: unknown[]) => Promise<unknown>;

const pl = new ScenarioApp();
const MINUTE = 60_000;
let loops: HeldLoops;

beforeEach(async () => {
	loops = await holdLoops();
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
	loops.restore();
});

// A pass held past the stop, standing in for the real one, proves the stop waits: the hold ends early only if the database starts closing.
// App code loads after boot sets the scenario workspace, so each loop imports its service late.
// `every` is the loop's own period, fired here; a loop without one is started by its method.
const LOOPS: {
	name: string;
	load: () => Promise<unknown>;
	step: string;
	every?: number;
	start?: string;
}[] = [
	{
		name: "a thread tree tick",
		load: async () => (await import("../../src/threads/tree/thread-tree.service.js")).ThreadTreeService,
		step: "sweepCancelled",
		every: 2_000,
	},
	{
		name: "a cron pass",
		load: async () => (await import("../../src/automation/cron/cron.service.js")).CronService,
		step: "tick",
		every: 30_000,
	},
	{
		name: "a settle teardown pass",
		load: async () => (await import("../../src/threads/thread-lifecycle.service.js")).ThreadLifecycleService,
		step: "teardownDue",
		every: 30_000,
	},
	{
		name: "a schedule evaluation",
		load: async () => (await import("../../src/automation/schedules/schedules.service.js")).SchedulesService,
		step: "evaluate",
		every: 30_000,
	},
	{
		name: "a PR subscription pass",
		load: async () =>
			(await import("../../src/threads/pr-subscriptions/pr-subscriptions.service.js")).PrSubscriptionsService,
		step: "tick",
		every: PR_WATCH_EVERY_MS,
	},
	{
		name: "a run workspace sweep",
		load: async () =>
			(await import("../../src/projects/run-workspaces/run-workspaces.service.js")).RunWorkspacesService,
		step: "sweep",
		every: 60 * MINUTE,
	},
	{
		name: "a telemetry check",
		load: async () => (await import("../../src/host/telemetry/telemetry.service.js")).TelemetryService,
		step: "checkInstallActive",
		every: 60 * MINUTE,
	},
	{
		name: "an attention scan",
		load: async () => (await import("../../src/threads/attention/attention.service.js")).AttentionService,
		step: "scanOnce",
		start: "scan",
	},
	{
		name: "a heartbeat",
		load: async () =>
			(await import("../../src/bootstrap/lifecycle/runtime-lifecycle.service.js")).RuntimeLifecycleService,
		step: "beat",
		every: MINUTE,
	},
	{
		name: "a token refresh sweep",
		load: async () => (await import("../../src/integrations/api/token-refresh.processor.js")).TokenRefreshProcessor,
		step: "process",
		every: 15 * MINUTE,
	},
	{
		name: "a remote branch pass",
		load: async () => (await import("../../src/threads/remote-branches.service.js")).RemoteBranchesService,
		step: "tick",
		every: PR_WATCH_EVERY_MS,
	},
	{
		name: "a push pass",
		load: async () => (await import("../../src/host/push/push.service.js")).PushService,
		step: "flush",
		every: 5_000,
	},
	{
		name: "a draft file sweep",
		load: async () => (await import("../../src/threads/composer/drafts.service.js")).DraftsService,
		step: "sweepOrphanFiles",
		every: 24 * 60 * MINUTE,
	},
];

describe("Stopping PrismaLens waits for its server loops", () => {
	it.each(LOOPS)(
		"Given $name in flight, When PrismaLens stops, Then the pass ends before the database starts closing",
		async ({ load, step, start, every }) => {
			const service = pl.resolve<Record<string, Pass>>((await load()) as never);
			const prisma = await pl.prisma();
			const order: string[] = [];
			let closing!: () => void;
			const closed = new Promise<void>((r) => {
				closing = r;
			});
			const close = prisma.onApplicationShutdown.bind(prisma);
			vi.spyOn(prisma, "onApplicationShutdown").mockImplementation(() => {
				// The workspace lock's shutdown closes it too; the first close is the one that counts.
				if (!order.includes("database closing")) order.push("database closing");
				closing();
				return close();
			});
			let entered!: () => void;
			const inFlight = new Promise<void>((r) => {
				entered = r;
			});
			vi.spyOn(service!, step).mockImplementationOnce(async () => {
				entered();
				await Promise.race([closed, sleep(2_000)]);
				order.push("pass ends");
			});

			const pass = start ? service![start]!() : undefined;
			if (every) loops.fire(every);
			await inFlight;
			await pl.stop();
			await pass;

			expect(order).toEqual(["pass ends", "database closing"]);
		},
	);
});
