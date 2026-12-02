// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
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
	it("opens /welcome at 560 by 640", () => {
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

	it("bounds both requests at 5 s: each signal comes from AbortSignal.timeout(5000)", async () => {
		const timeout = vi.spyOn(AbortSignal, "timeout");
		try {
			await firstRunPending(replying(200, {}), BASE);
			await skipFirstRun(replying(200, {}), BASE);
			expect(timeout.mock.calls).toEqual([[5_000], [5_000]]);
		} finally {
			timeout.mockRestore();
		}
	});
});
