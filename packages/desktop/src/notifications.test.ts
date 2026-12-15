// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type InvestigationStatus,
	type InvestigationSummary,
	createNotifier,
	holdUntilClicked,
	oneAtATime,
	reveal,
	runningCount,
} from "./notifications.js";

describe("notifications", () => {
	describe("oneAtATime", () => {
		it("skips calls while pending and runs again after resolution", async () => {
			let resolve!: () => void;
			const pending = new Promise<void>((done) => { resolve = done; });
			const run = vi.fn(() => pending);
			const poll = oneAtATime(run);
			const first = poll();
			await poll();
			expect(run).toHaveBeenCalledTimes(1);
			resolve();
			await first;
			await poll();
			expect(run).toHaveBeenCalledTimes(2);
		});

		it("runs again after rejection", async () => {
			const run = vi.fn().mockRejectedValueOnce(new Error("poll failed")).mockResolvedValueOnce(undefined);
			const poll = oneAtATime(run);
			await expect(poll()).rejects.toThrow("poll failed");
			expect(run).toHaveBeenCalledTimes(1);
			await poll();
			expect(run).toHaveBeenCalledTimes(2);
		});
	});
	describe("runningCount", () => {
		it("counts pending and running, not finished or cancelled", () => {
			const at = (status: InvestigationStatus, id: string): InvestigationSummary => ({ id, summary: null, status });
			expect(
				runningCount([at("pending", "a"), at("running", "b"), at("completed", "c"), at("failed", "d"), at("cancelled", "e")]),
			).toBe(2);
		});
	});

	describe("holdUntilClicked", () => {
		class FakeNotification extends EventEmitter {}

		it("holds a notification until it is clicked", () => {
			const held = new Set<FakeNotification>();
			const n = new FakeNotification();
			holdUntilClicked(held, n);
			expect(held.has(n)).toBe(true);
			n.emit("click");
			expect(held.has(n)).toBe(false);
		});

		it("lets the oldest go past the cap", () => {
			const held = new Set<FakeNotification>();
			const all = Array.from({ length: 4 }, () => new FakeNotification());
			for (const n of all) holdUntilClicked(held, n, 3);
			expect([...held]).toEqual(all.slice(1));
		});
	});

	describe("reveal", () => {
		const win = (minimized: boolean) => {
			const calls: string[] = [];
			return {
				calls,
				isMinimized: () => minimized,
				restore: () => calls.push("restore"),
				show: () => calls.push("show"),
				focus: () => calls.push("focus"),
			};
		};

		it("restores a minimized window before showing and focusing it", () => {
			const w = win(true);
			reveal(w);
			expect(w.calls).toEqual(["restore", "show", "focus"]);
		});

		it("shows and focuses a window that is not minimized", () => {
			const w = win(false);
			reveal(w);
			expect(w.calls).toEqual(["show", "focus"]);
		});
	});

	describe("createNotifier (#1487)", () => {
		type Args = Parameters<typeof createNotifier>;

		class FakeTray extends EventEmitter {
			displayBalloon = vi.fn();
			removeBalloon = vi.fn();
		}

		afterEach(() => {
			vi.useRealTimers();
		});

		describe("on Windows", () => {
			const setup = () => {
				vi.useFakeTimers();
				const tray = new FakeTray();
				// Constructing or probing Electron's Notification writes a Programs shortcut.
				const touched: string[] = [];
				// It answers like a supported one, so a wrong path fails on assertions, not a TypeError.
				const Forbidden = new Proxy(class {}, {
					get: (_target, key) => {
						touched.push(`get ${String(key)}`);
						return () => true;
					},
					construct: () => {
						touched.push("construct");
						return { on: () => {}, once: () => {}, show: () => {} };
					},
				});
				const notify = createNotifier(
					"win32",
					tray as unknown as Args[1],
					Forbidden as unknown as Args[2],
				);
				const post = (name: string) => {
					const click = vi.fn();
					notify({ title: `${name} title`, body: `${name} body` }, click);
					return click;
				};
				const emit = async (event: string) => {
					tray.emit(event);
					await vi.advanceTimersByTimeAsync(0);
				};
				const shown = () => tray.displayBalloon.mock.calls.map(([o]) => o);
				return { tray, touched, notify, post, emit, shown };
			};
			const balloon = (name: string) => ({
				title: `${name} title`,
				content: `${name} body`,
				iconType: "info",
			});

			it("shows a tray balloon and never touches Electron's Notification", async () => {
				const { touched, post, emit, shown } = setup();
				const click = post("a");
				expect(shown()).toEqual([balloon("a")]);
				await emit("balloon-show");
				await emit("balloon-click");
				expect(click).toHaveBeenCalledTimes(1);
				expect(touched).toEqual([]);
			});

			it("queues notices, and a click opens only the displayed one before the next shows", async () => {
				const { post, emit, shown } = setup();
				const a = post("a").mockImplementation(shown);
				const b = post("b").mockImplementation(shown);
				const c = post("c");
				expect(shown()).toEqual([balloon("a")]);

				await emit("balloon-show");
				await emit("balloon-click");
				expect([a, b, c].map((f) => f.mock.calls.length)).toEqual([1, 0, 0]);
				expect(a).toHaveReturnedWith([balloon("a")]);
				expect(shown()).toEqual([balloon("a"), balloon("b")]);

				await emit("balloon-show");
				await emit("balloon-click");
				expect([a, b, c].map((f) => f.mock.calls.length)).toEqual([1, 1, 0]);
				expect(b).toHaveReturnedWith([balloon("a"), balloon("b")]);
				expect(shown()).toEqual([balloon("a"), balloon("b"), balloon("c")]);
			});

			it("advances on balloon-closed without opening the closed notice", async () => {
				const { post, emit, shown } = setup();
				const a = post("a");
				const b = post("b");
				await emit("balloon-show");
				await emit("balloon-closed");
				expect(a).toHaveBeenCalledTimes(0);
				expect(b).toHaveBeenCalledTimes(0);
				expect(shown()).toEqual([balloon("a"), balloon("b")]);

				await emit("balloon-show");
				await emit("balloon-click");
				expect(a).toHaveBeenCalledTimes(0);
				expect(b).toHaveBeenCalledTimes(1);
			});

			it("removes a balloon not shown within 10 seconds and lets the next ones proceed, with no popup", async () => {
				const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
				try {
					const { tray, touched, post, shown } = setup();
					const a = post("a");
					const b = post("b");
					await vi.advanceTimersByTimeAsync(9_999);
					expect(tray.removeBalloon).toHaveBeenCalledTimes(0);
					expect(shown()).toEqual([balloon("a")]);

					await vi.advanceTimersByTimeAsync(1);
					expect(tray.removeBalloon).toHaveBeenCalledTimes(1);
					expect(shown()).toEqual([balloon("a"), balloon("b")]);

					// The second has its own 10 seconds, and the queue is usable afterwards.
					await vi.advanceTimersByTimeAsync(10_000);
					expect(tray.removeBalloon).toHaveBeenCalledTimes(2);
					const c = post("c");
					expect(shown()).toEqual([balloon("a"), balloon("b"), balloon("c")]);
					expect([a, b, c].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
					expect(touched).toEqual([]);
					expect(warn.mock.calls).toEqual([
						["Windows did not show the tray notification within 10 seconds"],
						["Windows did not show the tray notification within 10 seconds"],
					]);
				} finally {
					warn.mockRestore();
				}
			});

			it("keeps a balloon that did show past 10 seconds", async () => {
				const { tray, post, emit, shown } = setup();
				const a = post("a");
				post("b");
				await emit("balloon-show");
				await vi.advanceTimersByTimeAsync(60_000);
				expect(tray.removeBalloon).toHaveBeenCalledTimes(0);
				expect(shown()).toEqual([balloon("a")]);
				await emit("balloon-click");
				expect(a).toHaveBeenCalledTimes(1);
			});

			it("ignores a click once nothing is displayed, and shows the next notice at once", async () => {
				const { post, emit, shown } = setup();
				const a = post("a");
				await emit("balloon-show");
				await emit("balloon-closed");
				await emit("balloon-click");
				expect(a).toHaveBeenCalledTimes(0);
				post("b");
				expect(shown()).toEqual([balloon("a"), balloon("b")]);
			});

			it("maps silent to displayBalloon noSound and leaves plain notices unchanged", async () => {
				const { notify, emit, shown } = setup();
				notify({ title: "PrismaLens", body: "A thread finished.", silent: true }, vi.fn());
				await emit("balloon-show");
				await emit("balloon-closed");
				notify({ title: "PrismaLens", body: "A thread finished.", silent: false }, vi.fn());
				await emit("balloon-show");
				await emit("balloon-closed");
				notify({ title: "PrismaLens", body: "A thread finished." }, vi.fn());
				expect(shown()).toEqual([
					{ title: "PrismaLens", content: "A thread finished.", iconType: "info", noSound: true },
					{ title: "PrismaLens", content: "A thread finished.", iconType: "info", noSound: false },
					{ title: "PrismaLens", content: "A thread finished.", iconType: "info" },
				]);
			});
		});

		describe.each(["darwin", "linux"] as const)("on %s", (platform) => {
			const setup = (supported: boolean) => {
				const built: FakeElectronNotification[] = [];
				class FakeElectronNotification extends EventEmitter {
					static isSupported = vi.fn(() => supported);
					show = vi.fn();
					constructor(readonly options: unknown) {
						super();
						built.push(this);
					}
				}
				const tray = new FakeTray();
				const notify = createNotifier(
					platform,
					tray as unknown as Args[1],
					FakeElectronNotification as unknown as Args[2],
				);
				return { tray, built, notify, FakeElectronNotification };
			};

			it("shows an Electron Notification that runs its click, leaving the tray alone", () => {
				const { tray, built, notify } = setup(true);
				const click = vi.fn();
				notify({ title: "t", body: "b" }, click);
				expect(built.map((n) => n.options)).toEqual([{ title: "t", body: "b" }]);
				expect(built[0]?.show).toHaveBeenCalledTimes(1);
				expect(click).toHaveBeenCalledTimes(0);
				built[0]?.emit("click");
				expect(click).toHaveBeenCalledTimes(1);
				expect(tray.displayBalloon).toHaveBeenCalledTimes(0);
			});

			it("builds nothing when notifications are unsupported", () => {
				const { tray, built, notify, FakeElectronNotification } = setup(false);
				notify({ title: "t", body: "b" }, vi.fn());
				expect(FakeElectronNotification.isSupported).toHaveBeenCalledTimes(1);
				expect(built).toEqual([]);
				expect(tray.displayBalloon).toHaveBeenCalledTimes(0);
			});

			it("passes the silent flag through to Electron's Notification", () => {
				const { built, notify } = setup(true);
				notify({ title: "t", body: "b", silent: true }, vi.fn());
				notify({ title: "t", body: "b", silent: false }, vi.fn());
				expect(built.map((n) => n.options)).toEqual([
					{ title: "t", body: "b", silent: true },
					{ title: "t", body: "b", silent: false },
				]);
			});
		});
	});
});
