// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadPath } from "@prismalens/wire/thread-paths";

const ID = "6d3af3a6-04c7-4c05-a689-9fc400329c9d";

// The hold is module state: each test lands afresh.
let fp: typeof import("./first-paint");
beforeEach(async () => {
	vi.resetModules();
	fp = await import("./first-paint");
});

describe("a thread landing's first paint (#1193)", () => {
	it("starts the window's earlier page at once, not behind the calls held for the first paint", () => {
		fp.holdForFirstPaint(`/threads/${ID}`);
		const run = vi.fn(async () => "page");

		void fp.afterFirstPaint(
			`/api${threadPath(ID)}/window/page?gen=0&before=run%3A51&fold=true`,
			run,
		);

		expect(run).toHaveBeenCalledTimes(1);
	});

	it("still holds a call the transcript does not draw", () => {
		fp.holdForFirstPaint(`/threads/${ID}`);
		const run = vi.fn(async () => "about");

		void fp.afterFirstPaint("/api/settings/about", run);

		expect(run).toHaveBeenCalledTimes(0);
	});
});

describe("the load lane (#1193 bar 1.8)", () => {
	it("starts each queued load in a task of its own, so their preload work never joins into one long task", async () => {
		vi.useFakeTimers();
		try {
			const started: string[] = [];
			const load = (name: string) => () => {
				started.push(name);
				return new Promise<never>(() => {});
			};
			fp.later(load("a"));
			fp.later(load("b"), "soon");
			fp.later(load("c"), "soon");
			const perTask: number[] = [];
			for (let i = 0; i < 4; i++) {
				await vi.advanceTimersToNextTimerAsync();
				perTask.push(started.length);
			}

			expect([perTask, started]).toEqual([[1, 2, 3, 3], ["a", "b", "c"]]);
		} finally {
			vi.useRealTimers();
		}
	});
});
