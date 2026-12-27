// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prefetchWindow, takeWindow } from "./prefetch";

const host = new QueryClient();

const answers: Array<(v: unknown) => void> = [];
vi.mock("@/lib/api/orpc-client", () => ({
	client: {
		threadRuns: {
			openWindow: () =>
				new Promise((done) => {
					answers.push(done);
				}),
		},
	},
}));

describe("prefetchWindow", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		answers.length = 0;
	});

	// Over Slow 3G the page outlived its freshness in flight and was asked for twice (#1154).
	it("hands over a page still on its way, however long it has taken", () => {
		prefetchWindow(host, "t1", {});
		vi.advanceTimersByTime(45_000);
		expect(takeWindow(host, "t1", {})).not.toBeNull();
	});

	it("drops a page that arrived long before the view asked", async () => {
		prefetchWindow(host, "t2", {});
		answers[0]?.({});
		await vi.advanceTimersByTimeAsync(31_000);
		expect(takeWindow(host, "t2", {})).toBeNull();
	});
});
