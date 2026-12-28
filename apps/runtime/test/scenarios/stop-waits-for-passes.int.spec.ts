// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 }); // each case holds its pass 2 s and boots once; 3x the slowest, at least 5 s (#1154)

type Pass = (...args: unknown[]) => Promise<unknown>;

const pl = new ScenarioApp();

beforeEach(() => pl.boot(), 60_000);

afterAll(() => pl.dispose());

// A pass held past the stop, standing in for the real one, proves the stop waits: the hold ends early only if the database closes.
// App code loads after boot sets the scenario workspace, so each loop imports its service late.
const LOOPS = [
	{
		name: "a thread tree tick",
		load: async () => (await import("../../src/threads/tree/thread-tree.service.js")).ThreadTreeService,
		step: "sweepCancelled",
		start: "tick",
	},
	{
		name: "a cron pass",
		load: async () => (await import("../../src/automation/cron/cron.service.js")).CronService,
		step: "pass",
		start: "tick",
	},
	{
		name: "a settle teardown pass",
		load: async () => (await import("../../src/threads/thread-lifecycle.service.js")).ThreadLifecycleService,
		step: "teardownDue",
		start: "tick",
	},
	{
		name: "an attention scan",
		load: async () => (await import("../../src/threads/attention/attention.service.js")).AttentionService,
		step: "scanOnce",
		start: "scan",
	},
];

describe("Stopping PrismaLens waits for its server loops", () => {
	it.each(LOOPS)(
		"Given $name in flight, When PrismaLens stops, Then the pass ends before the database closes",
		async ({ load, step, start }) => {
			const service = pl.resolve<Record<string, Pass>>(await load());
			const { observeSqliteCalls } = await import("../../src/store/index.js");
			const order: string[] = [];
			let unobserve = () => {};
			const closed = new Promise<void>((r) => {
				unobserve = observeSqliteCalls((kind) => {
					if (kind !== "dispose") return;
					order.push("database closed");
					r();
				});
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

			const pass = service![start]!();
			await inFlight;
			await pl.stop();
			await pass;
			unobserve();

			expect(order).toEqual(["pass ends", "database closed"]);
		},
	);
});
