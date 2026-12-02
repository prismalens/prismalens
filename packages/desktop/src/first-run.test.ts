// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	firstRunPending,
	leftWelcome,
	skipFirstRun,
	WELCOME_PATH,
	WELCOME_SIZE,
} from "./first-run.js";

const BASE = "http://127.0.0.1:6473";

const replying = (status: number, body: unknown) =>
	vi.fn(async (_url: string, _init: RequestInit) =>
		new Response(JSON.stringify(body), { status }),
	);

describe("first run's small window (#1239 (e))", () => {
	// openWelcome lives in main.ts, which needs Electron: only the constants it reads are reachable here.
	it("exports /welcome and 560 by 640 as the small window's path and size", () => {
		expect([WELCOME_PATH, WELCOME_SIZE]).toEqual([
			"/welcome",
			{ width: 560, height: 640 },
		]);
	});

	it("leftWelcome stays on /welcome, /pair, another origin and a bad URL, and hands on any other path with its search", () => {
		expect(
			[
				"not a url",
				"https://elsewhere.example/new",
				`${BASE}/welcome`,
				`${BASE}/welcome?x=1`,
				`${BASE}/pair`,
				`${BASE}/pair/device`,
				`${BASE}/new`,
				`${BASE}/new?project=p1&draft=d1&setup=codex`,
			].map((u) => leftWelcome(u, BASE)),
		).toEqual([
			null,
			null,
			null,
			null,
			null,
			null,
			"/new",
			"/new?project=p1&draft=d1&setup=codex",
		]);
	});

	it("firstRunPending POSTs {} with credentials, the backend's origin and a timeout to the import check", async () => {
		const fetch = replying(200, { available: true, dismissed: false });
		expect(await firstRunPending(fetch, BASE)).toBe(true);
		expect(fetch.mock.calls).toEqual([
			[
				`${BASE}/api/projects/import/available`,
				{
					method: "POST",
					headers: { "content-type": "application/json", origin: BASE },
					body: "{}",
					credentials: "include",
					signal: expect.any(AbortSignal),
				},
			],
		]);
	});

	it("firstRunPending is false once dismissed, where import is unavailable, or with dismissed missing", async () => {
		expect(
			await Promise.all(
				[
					{ available: true, dismissed: true },
					{ available: false, dismissed: false },
					{ available: true },
				].map((b) => firstRunPending(replying(200, b), BASE)),
			),
		).toEqual([false, false, false]);
	});

	it("firstRunPending is false on a non-ok response and on a throw", async () => {
		const down = vi.fn(async () => {
			throw new TypeError("network down");
		});
		expect([
			await firstRunPending(
				replying(401, { available: true, dismissed: false }),
				BASE,
			),
			await firstRunPending(down, BASE),
		]).toEqual([false, false]);
	});

	it("skipFirstRun POSTs {dismissed: true} with credentials and the backend's origin, and answers true once saved", async () => {
		const fetch = replying(200, {});
		expect(await skipFirstRun(fetch, BASE)).toBe(true);
		expect(fetch.mock.calls).toEqual([
			[
				`${BASE}/api/projects/import/dismiss`,
				{
					method: "POST",
					headers: { "content-type": "application/json", origin: BASE },
					body: '{"dismissed":true}',
					credentials: "include",
					signal: expect.any(AbortSignal),
				},
			],
		]);
	});

	it("skipFirstRun answers false, without throwing, on a refusal and on a failed request", async () => {
		const down = vi.fn(async () => {
			throw new TypeError("network down");
		});
		expect([
			await skipFirstRun(replying(403, {}), BASE),
			await skipFirstRun(down, BASE),
		]).toEqual([false, false]);
	});

	/** A request that never answers and rejects when its signal aborts, as a real transport does. */
	const pending = vi.fn(
		(_url: string, init: RequestInit) =>
			new Promise<Response>((_ok, fail) => {
				init.signal?.addEventListener("abort", () =>
					fail(new DOMException("timed out", "TimeoutError")),
				);
			}),
	);

	describe("a request that never answers", () => {
		beforeEach(() => {
			vi.useFakeTimers();
			// Node's own timeout is not on the fake clock: abort on it instead.
			vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
				const c = new AbortController();
				setTimeout(() => c.abort(), ms);
				return c.signal;
			});
		});
		afterEach(() => {
			vi.restoreAllMocks();
			vi.useRealTimers();
		});

		it("firstRunPending stays pending until 5 s, then opens the app (false)", async () => {
			const done = vi.fn();
			void firstRunPending(pending, BASE).then(done);
			await vi.advanceTimersByTimeAsync(4_999);
			const early = done.mock.calls.length;
			await vi.advanceTimersByTimeAsync(1);
			expect([early, done.mock.calls]).toEqual([0, [[false]]]);
		});

		it("skipFirstRun stays pending until 5 s, then answers false, not saved", async () => {
			const done = vi.fn();
			void skipFirstRun(pending, BASE).then(done);
			await vi.advanceTimersByTimeAsync(4_999);
			const early = done.mock.calls.length;
			await vi.advanceTimersByTimeAsync(1);
			expect([early, done.mock.calls]).toEqual([0, [[false]]]);
		});
	});
});
