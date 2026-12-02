// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	firstRunNext,
	leftFirstRun,
	markLeftFirstRun,
	withDeadline,
} from "./first-run";

/** /api/instance answers with this body, fails when null, or never answers when "stall". */
let instance: { instanceId?: unknown } | null | "stall";
const asked: string[] = [];

beforeEach(() => {
	instance = { instanceId: "inst-a" };
	asked.length = 0;
	localStorage.clear();
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			asked.push(String(url));
			if (instance === "stall") return new Promise(() => {});
			if (instance === null) throw new TypeError("network down");
			return new Response(JSON.stringify(instance), { status: 200 });
		}),
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("withDeadline (#1239 (e))", () => {
	it("settles with the value, the fallback on a rejection, and the fallback at 3 s on a stall", async () => {
		vi.useFakeTimers();
		const ok = withDeadline(Promise.resolve("saved"), "fallback");
		const failed = withDeadline(Promise.reject(new Error("x")), "fallback");
		let stalled: string | undefined;
		void withDeadline(new Promise<string>(() => {}), "fallback").then(
			(v) => {
				stalled = v;
			},
		);
		await vi.advanceTimersByTimeAsync(2_999);
		const before = stalled;
		await vi.advanceTimersByTimeAsync(1);
		expect([await ok, await failed, before, stalled]).toEqual([
			"saved",
			"fallback",
			undefined,
			"fallback",
		]);
	});
});

describe("the device's left-first-run record (#1239 (e))", () => {
	it("is false until marked, then true under prismalens.firstRun.left.<instanceId>", async () => {
		const before = await leftFirstRun();
		await markLeftFirstRun();
		expect([
			before,
			await leftFirstRun(),
			localStorage.getItem("prismalens.firstRun.left.inst-a"),
			asked,
		]).toEqual([false, true, "1", ["/api/instance", "/api/instance", "/api/instance"]]);
	});

	it("keeps each workspace's record apart: inst-a's mark is not inst-b's", async () => {
		await markLeftFirstRun();
		instance = { instanceId: "inst-b" };
		expect(await leftFirstRun()).toBe(false);
	});

	it("reads false and writes nothing when /api/instance fails or names no string id", async () => {
		const seen: boolean[] = [];
		for (const body of [null, { instanceId: 7 }, {}] as const) {
			instance = body;
			await markLeftFirstRun();
			seen.push(await leftFirstRun());
		}
		expect([seen, localStorage.length]).toEqual([[false, false, false], 0]);
	});

	it("gives up on a stalled /api/instance at 3 s and reads false", async () => {
		vi.useFakeTimers();
		localStorage.setItem("prismalens.firstRun.left.inst-a", "1");
		instance = "stall";
		let left: boolean | undefined;
		void leftFirstRun().then((v) => {
			left = v;
		});
		await vi.advanceTimersByTimeAsync(2_999);
		const before = left;
		await vi.advanceTimersByTimeAsync(1);
		expect([before, left]).toEqual([undefined, false]);
	});
});

describe("firstRunNext (#1239 (e))", () => {
	it("returns an in-app path with its search, and null for itself, pairing, another host or a non-string", () => {
		expect(
			[
				"/new",
				"/threads/t1?tab=files",
				"/welcome",
				"/welcome?skip",
				"/pair",
				"/pair#abc",
				"//evil.example/new",
				"https://evil.example/new",
				"new",
				undefined,
				7,
			].map(firstRunNext),
		).toEqual([
			"/new",
			"/threads/t1?tab=files",
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
		]);
	});

	it("keeps a path that only starts with the word welcome", () => {
		expect(firstRunNext("/welcomed")).toBe("/welcomed");
	});
});
