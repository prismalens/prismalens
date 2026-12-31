// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inTime } from "./wait.js";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
	vi.useRealTimers();
});

it("gives what the work gives, and leaves no timer behind", async () => {
	expect(await inTime(1_000, Promise.resolve("done"), () => "late")).toBe("done");
	expect(vi.getTimerCount()).toBe(0);
});

it("throws the work's own error, and leaves no timer behind", async () => {
	const error = new TypeError("broke");
	await expect(inTime(1_000, Promise.reject(error), () => "late")).rejects.toBe(error);
	expect(vi.getTimerCount()).toBe(0);
});

it("gives what `late` gives at the limit and not before; the work's later failure goes nowhere", async () => {
	let fail = (_: Error) => {};
	const settled = vi.fn();
	const answer = inTime(1_000, new Promise<string>((_, no) => (fail = no)), () => "late");
	void answer.then(settled);
	await vi.advanceTimersByTimeAsync(999);
	expect(settled).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(await answer).toBe("late");
	// An unhandled rejection would fail this run.
	fail(new Error("too late"));
	await new Promise((next) => setImmediate(next));
});

it("throws what `late` throws", async () => {
	const error = new RangeError("no answer in 1 s");
	const answer = inTime(1_000, new Promise(() => {}), () => {
		throw error;
	});
	const thrown = expect(answer).rejects.toBe(error);
	await vi.advanceTimersByTimeAsync(1_000);
	await thrown;
});

it("a limit already past still ends the wait", async () => {
	const answer = inTime(-5, new Promise(() => {}), () => "late");
	await vi.advanceTimersByTimeAsync(0);
	expect(await answer).toBe("late");
});
