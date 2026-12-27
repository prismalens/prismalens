// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** When a sign-in request nobody answers ends, and what the screens are told of it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInRequests } from "./sign-in-requests.js";

const changed = vi.fn();
let requests: SignInRequests;

beforeEach(() => {
	changed.mockClear();
	requests = new SignInRequests(changed);
});
afterEach(() => requests.clear());

const add = (uid: string, seconds: number) =>
	requests.add({
		uid,
		address: "local",
		registration: `app-${uid}`,
		name: "Claude Code",
		kind: "claude-code",
		returnsTo: "localhost",
		seconds,
	});
/** How many signals came in the given time, with nobody reading the list. */
const signalsIn = (ms: number) => {
	changed.mockClear();
	vi.advanceTimersByTime(ms);
	return changed.mock.calls.length;
};

describe("a sign-in request nobody answers", () => {
	it("signals once when its 300 seconds are over, not before or again, and the list is then empty", () => {
		add("one", 300);
		expect(signalsIn(299_999)).toBe(0);
		expect(requests.open().map((r) => r.uid)).toEqual(["one"]);
		expect(signalsIn(1)).toBe(1);
		expect(signalsIn(600_000)).toBe(0);
		expect(requests.open()).toEqual([]);
	});

	it("signals at its own end when another ends later, and leaves that one in the list", () => {
		add("long", 300);
		add("short", 60);
		expect(signalsIn(59_999)).toBe(0);
		expect(signalsIn(1)).toBe(1);
		expect(requests.open().map((r) => r.uid)).toEqual(["long"]);
		expect(signalsIn(239_999)).toBe(0);
		expect(signalsIn(1)).toBe(1);
		expect(requests.open()).toEqual([]);
	});

	it("signals nothing later once it was withdrawn by a clear", () => {
		add("one", 300);
		requests.clear();
		expect(requests.open()).toEqual([]);
		expect(signalsIn(600_000)).toBe(0);
	});
});
