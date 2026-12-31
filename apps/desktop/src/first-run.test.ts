// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	firstRunPending,
	leftWelcome,
	openWelcomeWindow,
	skipFirstRun,
	type WelcomeWindowDeps,
} from "./first-run.js";

const BASE = "http://127.0.0.1:6473";

const replying = (status: number, body: unknown) =>
	vi.fn(
		async (_url: string, _init: RequestInit) =>
			new Response(JSON.stringify(body), { status }),
	);

describe("first run's small window (#1239 (e))", () => {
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

	describe("openWelcomeWindow", () => {
		/** An Electron window's surface as first-run.ts uses it; close() emits "closed" as Electron does. */
		class FakeWindow extends EventEmitter {
			destroyed = false;
			show = vi.fn();
			loadURL = vi.fn();
			close = vi.fn(() => {
				this.destroyed = true;
				this.emit("closed");
			});
			isDestroyed = () => this.destroyed;
			webContents = Object.assign(new EventEmitter(), {
				setWindowOpenHandler: vi.fn(),
			});
		}

		const opened = (over: Partial<WelcomeWindowDeps> = {}) => {
			const win = new FakeWindow();
			const ends: string[] = [];
			let ended: () => void = () => {};
			const done = new Promise<void>((r) => {
				ended = r;
			});
			const deps = {
				base: BASE,
				chrome: { icon: "app.png" } as BrowserWindowConstructorOptions,
				create: vi.fn((_o: BrowserWindowConstructorOptions) => win),
				fetch: replying(200, {}),
				queued: () => null,
				onShow: vi.fn(),
				guard: vi.fn(),
				end: vi.fn((path: string) => {
					ends.push(path);
					ended();
				}),
				...over,
			};
			const returned = openWelcomeWindow({
				...deps,
				create: (o) => deps.create(o) as unknown as BrowserWindow,
				guard: (w) => deps.guard(w),
			} as WelcomeWindowDeps);
			const settle = () => new Promise((r) => setTimeout(r, 0));
			return { win, deps, ends, done, returned, settle };
		};

		const navigate = (win: FakeWindow, url: string) =>
			win.webContents.emit("did-navigate", {}, url);

		it("creates a 560 by 640 fixed window, hidden, merged with the app's chrome, and loads /welcome", () => {
			const { win, deps, returned } = opened();
			expect({
				options: deps.create.mock.calls,
				loaded: win.loadURL.mock.calls,
				guarded: deps.guard.mock.calls[0]?.[0] === win,
				returned: returned === (win as unknown),
			}).toEqual({
				options: [
					[
						{
							width: 560,
							height: 640,
							resizable: false,
							maximizable: false,
							fullscreenable: false,
							center: true,
							title: "Welcome to PrismaLens",
							show: false,
							icon: "app.png",
						},
					],
				],
				loaded: [[`${BASE}/welcome`]],
				guarded: true,
				returned: true,
			});
		});

		it("shows the window and calls onShow once on ready-to-show, not before", () => {
			const { win, deps } = opened();
			const before = [
				win.show.mock.calls.length,
				deps.onShow.mock.calls.length,
			];
			win.emit("ready-to-show");
			win.emit("ready-to-show");
			expect([
				before,
				win.show.mock.calls.length,
				deps.onShow.mock.calls.length,
			]).toEqual([[0, 0], 1, 1]);
		});

		it("hands /new?project=p to the main window once and closes, with no dismiss after the closed event", async () => {
			const { win, deps, ends, settle } = opened();
			navigate(win, `${BASE}/new?project=p`);
			win.webContents.emit("did-navigate-in-page", {}, `${BASE}/other`);
			await settle();
			expect({
				ends,
				closes: win.close.mock.calls.length,
				posts: (deps.fetch as ReturnType<typeof replying>).mock.calls.length,
			}).toEqual({ ends: ["/new?project=p"], closes: 1, posts: 0 });
		});

		it("stays open on /welcome and /pair, ending nothing", async () => {
			const { win, ends, settle } = opened();
			navigate(win, `${BASE}/welcome?skip=true`);
			navigate(win, `${BASE}/pair/device`);
			win.webContents.emit("did-navigate-in-page", {}, `${BASE}/welcome`);
			await settle();
			expect({ ends, closes: win.close.mock.calls.length }).toEqual({
				ends: [],
				closes: 0,
			});
		});

		it("closing with no hand-off posts the dismiss and opens the app on / once it is saved", async () => {
			const { win, deps, done, ends } = opened();
			win.emit("closed");
			await done;
			const fetch = deps.fetch as ReturnType<typeof replying>;
			expect({
				ends,
				url: fetch.mock.calls[0]?.[0],
				body: fetch.mock.calls[0]?.[1].body,
			}).toEqual({
				ends: ["/"],
				url: `${BASE}/api/projects/import/dismiss`,
				body: '{"dismissed":true}',
			});
		});

		it("a dismiss that is not saved ends on /welcome?skip=true, so the page records the skip", async () => {
			const { win, done, ends } = opened({ fetch: replying(500, {}) });
			win.emit("closed");
			await done;
			expect(ends).toEqual(["/welcome?skip=true"]);
		});

		it("a dismiss that throws, with Settings queued, ends on /welcome?skip=true&next=%2Fsettings%2Fagents", async () => {
			const down = vi.fn(async () => {
				throw new TypeError("network down");
			});
			const { win, done, ends } = opened({
				fetch: down,
				queued: () => "/settings/agents",
			});
			win.emit("closed");
			await done;
			expect(ends).toEqual(["/welcome?skip=true&next=%2Fsettings%2Fagents"]);
		});

		it("a main-frame did-fail-load ends on / and closes the window once, while a subframe failure ends nothing", async () => {
			const sub = opened();
			sub.win.webContents.emit(
				"did-fail-load",
				{},
				-3,
				"x",
				`${BASE}/f`,
				false,
			);
			await sub.settle();
			const main = opened();
			main.win.webContents.emit(
				"did-fail-load",
				{},
				-105,
				"x",
				`${BASE}/welcome`,
				true,
			);
			await main.settle();
			expect({
				sub: sub.ends,
				main: main.ends,
				mainCloses: main.win.close.mock.calls.length,
			}).toEqual({ sub: [], main: ["/"], mainCloses: 1 });
		});

		it("render-process-gone ends on / and closes the window once, with no dismiss", async () => {
			const { win, deps, ends, settle } = opened();
			win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
			await settle();
			expect({
				ends,
				closes: win.close.mock.calls.length,
				posts: (deps.fetch as ReturnType<typeof replying>).mock.calls.length,
			}).toEqual({ ends: ["/"], closes: 1, posts: 0 });
		});

		it("denies every window the page tries to open", () => {
			const { win } = opened();
			const handler = win.webContents.setWindowOpenHandler.mock
				.calls[0]?.[0] as (d: { url: string }) => unknown;
			expect(handler({ url: "https://elsewhere.example/" })).toEqual({
				action: "deny",
			});
		});
	});
});
