// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as real } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 60_000 });

/** A background pass waits at least this long between turns; shorter waits stay real. */
const BACKGROUND_MS = 15_000;

/** Timers a test fires itself: whatever waits long enough to be a background pass is kept here. */
function heldTimers() {
	const waiting = new Map<object, () => void>();
	const arm =
		(set: typeof setTimeout | typeof setInterval) =>
		(run: () => void, ms = 0) => {
			if (ms < BACKGROUND_MS) return set(run, ms);
			const timer = setTimeout(() => {}, 0);
			waiting.set(timer, run);
			return timer;
		};
	const disarm = (timer?: NodeJS.Timeout | string | number) => {
		if (typeof timer === "object") waiting.delete(timer);
		clearTimeout(timer);
	};
	return {
		timers: {
			setTimeout: arm(setTimeout) as typeof setTimeout,
			setInterval: arm(setInterval) as typeof setInterval,
			clearTimeout: disarm,
			clearInterval: disarm,
		},
		fire: () => {
			const due = [...waiting.values()];
			for (const run of due) run();
			return due.length;
		},
	};
}

const pl = new ScenarioApp();
const held = heldTimers();
const queriesAfterClose: string[] = [];
let fired = 0;
let queriesOfPasses = 0;

beforeAll(async () => {
	const clock = await import("../../src/host/clock.js");
	const { observeSqliteCalls, SqliteWorkerAdapter } = await import(
		"../../src/store/sqlite-worker-adapter.js"
	);
	clock.useTimers(held.timers);
	await pl.boot();
	const connect = SqliteWorkerAdapter.prototype.connect;
	vi.spyOn(SqliteWorkerAdapter.prototype, "connect").mockImplementation(
		function (this: InstanceType<typeof SqliteWorkerAdapter>) {
			if (this.ended)
				queriesAfterClose.push(new Error("a late query").stack ?? "");
			return connect.call(this);
		},
	);
	const unobserve = observeSqliteCalls(() => queriesOfPasses++);

	fired = held.fire();
	await pl.stop();

	unobserve();
	// A pass that outlived the stop asks for the closed database within this time.
	await real(1_000);
	clock.useTimers(null);
});

afterAll(() => pl.dispose());

describe("a stop while every background pass is under way", () => {
	it("starts the passes, which read the database", () => {
		expect(fired).toBeGreaterThan(8);
		expect(queriesOfPasses).toBeGreaterThan(8);
	});

	it("closes the database only once each of them has ended", () => {
		expect(queriesAfterClose).toEqual([]);
	});
});
