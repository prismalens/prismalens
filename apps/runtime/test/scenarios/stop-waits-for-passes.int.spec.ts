// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import { PR_WATCH_EVERY_MS } from "@prismalens/wire";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type HeldLoops, holdLoops } from "./support/held-loops.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { onDatabaseClose, replaceNextPass } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 30_000 }); // each case holds its pass 2 s and boots once; 3x the slowest, at least 5 s (#1154)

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
// `every` is the loop's own period, fired here; a loop without one is started by its method.
const LOOPS: {
	name: string;
	loop: Parameters<typeof replaceNextPass>[1];
	step: string;
	every?: number;
	start?: string;
}[] = [
	{
		name: "a thread tree tick",
		loop: "threadTree",
		step: "sweepCancelled",
		every: 2_000,
	},
	{
		name: "a cron pass",
		loop: "cron",
		step: "tick",
		every: 30_000,
	},
	{
		name: "a settle teardown pass",
		loop: "threadLifecycle",
		step: "teardownDue",
		every: 30_000,
	},
	{
		name: "a schedule evaluation",
		loop: "schedules",
		step: "evaluate",
		every: 30_000,
	},
	{
		name: "a PR subscription pass",
		loop: "prSubscriptions",
		step: "tick",
		every: PR_WATCH_EVERY_MS,
	},
	{
		name: "a run workspace sweep",
		loop: "runWorkspaces",
		step: "sweep",
		every: 60 * MINUTE,
	},
	{
		name: "a telemetry check",
		loop: "telemetry",
		step: "checkInstallActive",
		every: 60 * MINUTE,
	},
	{
		name: "an attention scan",
		loop: "attention",
		step: "scanOnce",
		start: "scan",
	},
	{
		name: "a heartbeat",
		loop: "runtimeLifecycle",
		step: "beat",
		every: MINUTE,
	},
	{
		name: "a token refresh sweep",
		loop: "tokenRefresh",
		step: "process",
		every: 15 * MINUTE,
	},
	{
		name: "a remote branch pass",
		loop: "remoteBranches",
		step: "tick",
		every: PR_WATCH_EVERY_MS,
	},
	{
		name: "a push pass",
		loop: "push",
		step: "flush",
		every: 5_000,
	},
	{
		name: "a draft file sweep",
		loop: "drafts",
		step: "sweepOrphanFiles",
		every: 24 * 60 * MINUTE,
	},
];

describe("Stopping PrismaLens waits for its server loops", () => {
	it.each(LOOPS)(
		"Given $name in flight, When PrismaLens stops, Then the pass ends before the database starts closing",
		async ({ loop, step, start, every }) => {
			const order: string[] = [];
			let closing!: () => void;
			const closed = new Promise<void>((r) => {
				closing = r;
			});
			await onDatabaseClose(pl, () => {
				order.push("database closing");
				closing();
			});
			let entered!: () => void;
			const inFlight = new Promise<void>((r) => {
				entered = r;
			});
			const service = await replaceNextPass(pl, loop, step, async () => {
				entered();
				await Promise.race([closed, sleep(2_000)]);
				order.push("pass ends");
			});

			const pass = start ? service.start(start) : undefined;
			if (every) loops.fire(every);
			await inFlight;
			await pl.stop();
			await pass;

			expect(order).toEqual(["pass ends", "database closing"]);
		},
	);
});
