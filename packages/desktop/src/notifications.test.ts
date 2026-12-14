// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type Ask,
	type FinishedInvestigation,
	type InvestigationStatus,
	type InvestigationSummary,
	askNotificationText,
	askSnapshot,
	createNotifier,
	holdUntilClicked,
	newlyAsking,
	newlyFinished,
	oneAtATime,
	notificationText,
	reveal,
	runningCount,
	runPath,
	snapshot,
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

	describe("newlyFinished", () => {
		it("announces running -> completed transition", () => {
			const previous = new Map<string, InvestigationStatus>([
				["inv-1", "running"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-1",
					summary: "API latency spike",
					status: "completed",
					incidentId: "inc-100",
				},
			];
			expect(newlyFinished(previous, current)).toEqual([
				{
					id: "inv-1",
					summary: "API latency spike",
					status: "completed",
					incidentId: "inc-100",
				},
			]);
		});

		it("announces running -> failed transition", () => {
			const previous = new Map<string, InvestigationStatus>([
				["inv-2", "running"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-2",
					summary: "Database connection timeouts",
					status: "failed",
					incidentId: "inc-101",
				},
			];
			expect(newlyFinished(previous, current)).toEqual([
				{
					id: "inv-2",
					summary: "Database connection timeouts",
					status: "failed",
					incidentId: "inc-101",
				},
			]);
		});

		it("does not announce pending -> running transition", () => {
			const previous = new Map<string, InvestigationStatus>([
				["inv-3", "pending"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-3",
					summary: "Queue worker backlog",
					status: "running",
				},
			];
			expect(newlyFinished(previous, current)).toEqual([]);
		});

		it("announces finished threads when the last poll was empty", () => {
			const previous = new Map<string, InvestigationStatus>();
			const current: InvestigationSummary[] = [
				{
					id: "inv-4a",
					summary: "Historical completed investigation",
					status: "completed",
				},
				{
					id: "inv-4b",
					summary: "Historical failed investigation",
					status: "failed",
				},
			];
			expect(newlyFinished(previous, current)).toEqual([
				{ id: "inv-4a", summary: "Historical completed investigation", status: "completed", incidentId: undefined },
				{ id: "inv-4b", summary: "Historical failed investigation", status: "failed", incidentId: undefined },
			]);
		});

		it("announces a finished thread created since the last poll", () => {
			const previous = new Map<string, InvestigationStatus>([["inv-old", "completed"]]);
			const current: InvestigationSummary[] = [
				{ id: "inv-new", summary: "New investigation", status: "completed" },
				{ id: "inv-old", summary: "Old investigation", status: "completed" },
			];
			expect(newlyFinished(previous, current)).toEqual([
				{ id: "inv-new", summary: "New investigation", status: "completed", incidentId: undefined },
			]);
		});

		it("does not announce older history sliding into the poll window", () => {
			const previous = new Map<string, InvestigationStatus>([["inv-top", "running"]]);
			const current: InvestigationSummary[] = [
				{ id: "inv-top", summary: "Running investigation", status: "running" },
				{ id: "inv-slid", summary: "Older investigation", status: "completed" },
			];
			expect(newlyFinished(previous, current)).toEqual([]);
		});

		it("does not announce completed -> completed transition", () => {
			const previous = new Map<string, InvestigationStatus>([
				["inv-5a", "completed"],
				["inv-5b", "failed"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-5a",
					summary: "Already completed",
					status: "completed",
				},
				{
					id: "inv-5b",
					summary: "Already failed",
					status: "failed",
				},
			];
			expect(newlyFinished(previous, current)).toEqual([]);
		});

		it("never announces cancelled investigations", () => {
			const fromRunning = new Map<string, InvestigationStatus>([
				["inv-6a", "running"],
			]);
			const currentRunningToCancelled: InvestigationSummary[] = [
				{
					id: "inv-6a",
					summary: "Cancelled after running",
					status: "cancelled",
				},
			];
			expect(newlyFinished(fromRunning, currentRunningToCancelled)).toEqual([]);

			const fromPending = new Map<string, InvestigationStatus>([
				["inv-6b", "pending"],
			]);
			const currentPendingToCancelled: InvestigationSummary[] = [
				{
					id: "inv-6b",
					summary: "Cancelled while pending",
					status: "cancelled",
				},
			];
			expect(newlyFinished(fromPending, currentPendingToCancelled)).toEqual([]);

			const firstSeenCancelled: InvestigationSummary[] = [
				{
					id: "inv-6c",
					summary: "First seen cancelled",
					status: "cancelled",
				},
			];
			expect(newlyFinished(new Map(), firstSeenCancelled)).toEqual([]);
		});

		it("ignores a finished investigation dropped from the list", () => {
			const previous = new Map<string, InvestigationStatus>([
				["inv-7a", "running"],
				["inv-7b", "completed"],
			]);
			const current: InvestigationSummary[] = [];
			expect(newlyFinished(previous, current)).toEqual([]);
		});

		it("returns id, summary, status, and incidentId", () => {
			const previous = new Map<string, InvestigationStatus>([
				["inv-with-inc", "running"],
				["inv-without-inc", "running"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-with-inc",
					summary: "With Incident",
					status: "completed",
					incidentId: "inc-999",
				},
				{
					id: "inv-without-inc",
					summary: "Without Incident",
					status: "failed",
				},
			];
			expect(newlyFinished(previous, current)).toEqual([
				{
					id: "inv-with-inc",
					summary: "With Incident",
					status: "completed",
					incidentId: "inc-999",
				},
				{
					id: "inv-without-inc",
					summary: "Without Incident",
					status: "failed",
					incidentId: undefined,
				},
			]);
		});
	});

	describe("snapshot", () => {
		it("builds the map of investigation ids to statuses", () => {
			const current: InvestigationSummary[] = [
				{ id: "inv-1", summary: "One", status: "running" },
				{ id: "inv-2", summary: "Two", status: "completed" },
				{ id: "inv-3", summary: "Three", status: "pending" },
			];
			const map = snapshot(current);
			expect(map).toBeInstanceOf(Map);
			expect(map.size).toBe(3);
			expect(map.get("inv-1")).toBe("running");
			expect(map.get("inv-2")).toBe("completed");
			expect(map.get("inv-3")).toBe("pending");
		});
	});

	describe("notificationText (#1020): worded by what the thread owes", () => {
		it("a finished report reads 'Report ready', with the summary as body", () => {
			const inv: FinishedInvestigation = {
				id: "inv-1",
				summary: "High CPU usage across nodes",
				status: "completed",
				kind: "report",
			};
			expect(notificationText(inv)).toEqual({
				title: "Report ready",
				body: "High CPU usage across nodes",
			});
		});

		it("a failed report reads 'Report failed'", () => {
			const inv: FinishedInvestigation = {
				id: "inv-2",
				summary: "OOM killer invoked on cluster",
				status: "failed",
				kind: "report",
			};
			expect(notificationText(inv)).toEqual({
				title: "Report failed",
				body: "OOM killer invoked on cluster",
			});
		});

		it("a chat reads 'Thread answered' or 'Thread failed', never an investigation", () => {
			const chat: FinishedInvestigation = {
				id: "inv-4",
				summary: "Use the retry helper",
				status: "completed",
				kind: "chat",
			};
			expect(notificationText(chat)).toEqual({
				title: "Thread answered",
				body: "Use the retry helper",
			});
			expect(notificationText({ ...chat, status: "failed" }).title).toBe(
				"Thread failed",
			);
		});

		it("an older backend's run with no kind and no summary reads as a report, with an empty body", () => {
			const inv: FinishedInvestigation = {
				id: "inv-3",
				summary: null,
				status: "failed",
			};
			expect(notificationText(inv)).toEqual({
				title: "Report failed",
				body: "",
			});
		});

		it("newlyFinished carries the kind through", () => {
			const done = newlyFinished(new Map([["c", "running"]]), [
				{ id: "c", summary: null, status: "completed", kind: "chat" },
			]);
			expect(done[0]?.kind).toBe("chat");
		});
	});

	describe("newlyAsking (#673 w21)", () => {
		it("announces a waiting run on the first poll-like case (empty previous)", () => {
			const previous = new Map<string, string>();
			const current: InvestigationSummary[] = [
				{
					id: "inv-1",
					summary: null,
					status: "running",
					incidentId: "inc-100",
					incidentNumber: 7,
					awaitingApprovalAt: "2026-10-09T10:00:00Z",
				},
			];
			expect(newlyAsking(previous, current)).toEqual([
				{
					id: "inv-1",
					incidentId: "inc-100",
					incidentNumber: 7,
					since: "2026-10-09T10:00:00Z",
				},
			]);
		});

		it("does not announce the same awaitingApprovalAt again", () => {
			const previous = new Map<string, string>([
				["inv-1", "2026-10-09T10:00:00Z"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-1",
					summary: null,
					status: "running",
					awaitingApprovalAt: "2026-10-09T10:00:00Z",
				},
			];
			expect(newlyAsking(previous, current)).toEqual([]);
		});

		it("announces a new awaitingApprovalAt on the same run", () => {
			const previous = new Map<string, string>([
				["inv-1", "2026-10-09T10:00:00Z"],
			]);
			const current: InvestigationSummary[] = [
				{
					id: "inv-1",
					summary: null,
					status: "running",
					awaitingApprovalAt: "2026-10-09T10:05:00Z",
				},
			];
			expect(newlyAsking(previous, current)).toEqual([
				{
					id: "inv-1",
					incidentId: undefined,
					incidentNumber: undefined,
					since: "2026-10-09T10:05:00Z",
				},
			]);
		});
	});

	describe("askNotificationText (#673 w21)", () => {
		it("formats title with INC-n when incidentNumber is present", () => {
			const ask: Ask = {
				id: "inv-1",
				incidentNumber: 7,
				since: "2026-10-09T10:00:00Z",
			};
			expect(askNotificationText(ask).title).toBe(
				"INC-7 is waiting for your approval",
			);
		});

		it("formats title with 'A run' without a number", () => {
			const ask: Ask = {
				id: "inv-1",
				since: "2026-10-09T10:00:00Z",
			};
			expect(askNotificationText(ask).title).toBe(
				"A run is waiting for your approval",
			);
		});
	});

	describe("askSnapshot (#673 w21)", () => {
		it("keeps only waiting runs", () => {
			const current: InvestigationSummary[] = [
				{
					id: "inv-1",
					summary: null,
					status: "running",
					awaitingApprovalAt: "2026-10-09T10:00:00Z",
				},
				{
					id: "inv-2",
					summary: null,
					status: "running",
					awaitingApprovalAt: null,
				},
				{
					id: "inv-3",
					summary: null,
					status: "pending",
				},
			];
			const result = askSnapshot(current);
			expect(result).toBeInstanceOf(Map);
			expect(result.size).toBe(1);
			expect(result.get("inv-1")).toBe("2026-10-09T10:00:00Z");
		});
	});

	describe("runPath", () => {
		it("opens the run in its incident's conversation", () => {
			expect(runPath({ id: "inv-1", incidentId: "inc-1" })).toBe(
				"/incidents/inc-1/conversation?thread=inv-1",
			);
		});

		it("falls back to the run's own address, which finds its incident", () => {
			expect(runPath({ id: "inv-1" })).toBe("/threads/inv-1");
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
				return { tray, touched, post, emit, shown };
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
		});
	});
});
