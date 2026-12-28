// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	clearReceipt,
	coalescedList,
	containPrevious,
	endLeftovers,
	machineRestarted,
	markMachine,
	type OsProcess,
	type ProcessHost,
	procStartTime,
	readReceipt,
	recordLeftovers,
	setMachine,
	snapshotReceipt,
	stampOf,
	startReceipt,
	treeOf,
	watchReceipt,
	writeReceipt,
} from "./harness-receipt.js";

const T = 1_700_000_000_000;

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function winHost(table: OsProcess[], stubborn = new Set<number>()): ProcessHost & { killed: number[] } {
	const killed: number[] = [];
	return {
		platform: "win32",
		killed,
		list: () => table,
		groupAlive: () => false,
		kill: (pid) => {
			killed.push(pid);
			if (stubborn.has(pid)) return;
			const i = table.findIndex((p) => p.pid === pid);
			if (i >= 0) table.splice(i, 1);
		},
		sleep: async () => {},
		identity: () => ({ host: "win", boot: null }),
		startOf: () => null,
	};
}

describe("which start of the machine a turn began on", () => {
	it("goes with the receipt when the agent's end is proven", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			setMachine(() => ({ host: "pc", boot: "1", upSince: 0 }));
			markMachine(dir);
			setMachine(() => ({ host: "pc", boot: "2", upSince: Date.now() + 1 }));
			expect(machineRestarted(dir)).toBe(true);
			clearReceipt(dir);
			expect(machineRestarted(dir)).toBe(false);
		} finally {
			setMachine(null);
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

it("a new start count alone, with the system up since before the mark, is a wake from hibernation and never a restart", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
	const start = (boot: string, upSince: number) => () => ({ host: "pc", boot, upSince });
	try {
		setMachine(start("1", 1_000));
		vi.spyOn(Date, "now").mockReturnValue(5_000);
		markMachine(dir);
		setMachine(start("2", 1_000));
		expect(machineRestarted(dir)).toBe(false);
		setMachine(start("2", 5_001));
		expect(machineRestarted(dir)).toBe(true);
		setMachine(start("1", 5_001));
		expect(machineRestarted(dir)).toBe(false);
	} finally {
		vi.restoreAllMocks();
		setMachine(null);
		rmSync(dir, { recursive: true, force: true });
	}
});

it("an agent whose start couldn't be marked keeps its receipt, and never an earlier turn's mark", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
	try {
		setMachine(() => ({ host: "pc", boot: "1", upSince: 0 }));
		startReceipt(dir, 11);
		setMachine(() => {
			throw new Error("no answer");
		});
		startReceipt(dir, 22);
		expect(readReceipt(dir)?.pid).toBe(22);
		setMachine(() => ({ host: "pc", boot: "2", upSince: Date.now() + 1 }));
		expect(machineRestarted(dir)).toBe(false);
	} finally {
		setMachine(null);
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("harness receipt (#981 OBJ-010)", () => {
	it("round-trips through the run dir and clears", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			expect(readReceipt(dir)).toBeNull();
			writeReceipt(dir, 4120, T);
			expect(readReceipt(dir)).toEqual({ pid: 4120, startedAt: T });
			clearReceipt(dir);
			expect(readReceipt(dir)).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("walks the tree from the root by parent pid, orphans included, and skips a reused pid", () => {
		const all: OsProcess[] = [
			{ pid: 4120, parent: 1, created: T + 50 },
			{ pid: 5000, parent: 4120, created: T + 1_000 },
			{ pid: 6000, parent: 5000, created: T + 2_000 },
			// The root died; its child keeps the parent pid.
			{ pid: 7000, parent: 4120, created: T + 3_000 },
			// Created before the root started: an older process that was handed a reused parent pid.
			{ pid: 8000, parent: 4120, created: T - 60_000 },
		];
		expect(treeOf({ pid: 4120, startedAt: T }, all).map((p) => p.pid).sort()).toEqual([4120, 5000, 6000, 7000]);
		// The pid now belongs to an unrelated process started long after.
		expect(treeOf({ pid: 4120, startedAt: T - 3_600_000 }, [{ pid: 4120, parent: 1, created: T }])).toEqual([]);
	});

	it("no receipt, or nothing left of the tree, is contained", async () => {
		expect(await containPrevious(null, winHost([]))).toEqual({ gone: true });
		const host = winHost([{ pid: 99, parent: 1, created: T }]);
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: true });
		expect(host.killed).toEqual([]);
	});

	it("kills a surviving tree, then reports it contained", async () => {
		const host = winHost([
			{ pid: 4120, parent: 1, created: T },
			{ pid: 5000, parent: 4120, created: T + 10 },
		]);
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: true });
		expect(host.killed.sort()).toEqual([4120, 5000]);
	});

	it("a process that will not die is not contained, so the run is not resumed", async () => {
		const host = winHost([{ pid: 4120, parent: 1, created: T }], new Set([4120]));
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: false, why: "survivors" });
	});

	it("kills nothing once its signal aborts, waiting on a slow process listing", async () => {
		const stop = new AbortController();
		const host = winHost([{ pid: 4120, parent: 1, created: T }]);
		const table = host.list();
		host.list = async () => {
			stop.abort();
			return table;
		};
		expect(
			await containPrevious({ pid: 4120, startedAt: T }, host, stop.signal),
		).toEqual({ gone: false, why: "aborted" });
		expect(host.killed).toEqual([]);
	});

	// A Windows listing that times out on a loaded machine proves nothing about the tree (#937).
	it("a listing that rejects once, then shows an empty tree, is contained", async () => {
		const host = winHost([]);
		let calls = 0;
		host.list = async () => {
			calls++;
			if (calls === 1) throw new Error("listing timed out");
			return [];
		};
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: true });
		expect(calls).toBe(2);
		expect(host.killed).toEqual([]);
	});

	it("a listing that rejects once, then shows a live tree, kills it and is contained", async () => {
		const table: OsProcess[] = [{ pid: 4120, parent: 1, created: T }];
		const host = winHost(table);
		const list = host.list;
		let calls = 0;
		host.list = async () => {
			calls++;
			if (calls === 1) throw new Error("listing timed out");
			return list();
		};
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: true });
		expect(host.killed).toEqual([4120]);
		expect(calls).toBe(3);
	});

	it("a listing that always rejects is never contained, after 8 attempts and a final check", async () => {
		const host = winHost([]);
		let calls = 0;
		host.list = async () => {
			calls++;
			throw new Error("listing timed out");
		};
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: false, why: "listing-failed" });
		expect(calls).toBe(9);
		expect(host.killed).toEqual([]);
	});

	it("a listing that fails 7 times, then shows an empty tree, is contained", async () => {
		const host = winHost([]);
		let calls = 0;
		host.list = async () => {
			calls++;
			if (calls <= 7) throw new Error("listing timed out");
			return [];
		};
		expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: true });
		expect(calls).toBe(8);
		expect(host.killed).toEqual([]);
	});

	describe("POSIX kills the group only once it is proven the harness's", () => {
		const STAMP = { host: "box", boot: "boot-1", leaderStart: 88_000 };
		function posixHost(now: { host?: string; boot?: string | null; leader?: number | null } = {}) {
			let alive = true;
			const kills: [number, boolean][] = [];
			const host: ProcessHost = {
				platform: "linux",
				list: () => [],
				groupAlive: () => alive,
				kill: (pid, group) => {
					kills.push([pid, group]);
					alive = false;
				},
				sleep: async () => {},
				identity: () => ({ host: now.host ?? "box", boot: now.boot === undefined ? "boot-1" : now.boot }),
				startOf: () => (now.leader === undefined ? 88_000 : now.leader),
			};
			return { host, kills };
		}

		it("kills the whole group when host, boot and leader start all match", async () => {
			const { host, kills } = posixHost();
			expect(await containPrevious({ pid: 4120, startedAt: T, ...STAMP }, host)).toEqual({ gone: true });
			expect(kills).toEqual([[4120, true]]);
		});

		it("leaves a leaderless group alone in the same boot: its id may be a stranger's reused group whose leader exited", async () => {
			// The harness group emptied; an unrelated group took id 4120, then its leader exited leaving children.
			for (const receipt of [
				{ pid: 4120, startedAt: T, ...STAMP },
				{ pid: 4120, startedAt: T, host: "box", boot: "boot-1" },
			]) {
				const { host, kills } = posixHost({ leader: null });
				expect(await containPrevious(receipt, host)).toEqual({ gone: false, why: "unproven-owner" });
				expect(kills).toEqual([]);
			}
		});

		it("leaves a pid reused by another process alone, and is not contained", async () => {
			const { host, kills } = posixHost({ leader: 99_000 });
			expect(await containPrevious({ pid: 4120, startedAt: T, ...STAMP }, host)).toEqual({ gone: false, why: "unproven-owner" });
			expect(kills).toEqual([]);
		});

		it("a receipt from an earlier boot of this host is gone without a kill", async () => {
			const { host, kills } = posixHost({ boot: "boot-2", leader: 12 });
			expect(await containPrevious({ pid: 4120, startedAt: T, ...STAMP }, host)).toEqual({ gone: true });
			expect(kills).toEqual([]);
		});

		it("a receipt from another host, an unreadable boot, or one written before the stamp is not contained and kills nothing", async () => {
			for (const [receipt, now] of [
				[{ pid: 4120, startedAt: T, ...STAMP }, { host: "other" }],
				[{ pid: 4120, startedAt: T, ...STAMP }, { boot: null }],
				[{ pid: 4120, startedAt: T }, {}],
			] as const) {
				const { host, kills } = posixHost(now);
				expect(await containPrevious(receipt, host)).toEqual({ gone: false, why: "unproven-owner" });
				expect(kills).toEqual([]);
			}
		});

		it("a group that survives its kills is tried 3 times, killed each time, then not contained", async () => {
			const { host, kills } = posixHost();
			let sleeps = 0;
			host.groupAlive = () => true;
			host.sleep = async () => {
				sleeps++;
			};
			expect(await containPrevious({ pid: 4120, startedAt: T, ...STAMP }, host)).toEqual({ gone: false, why: "survivors" });
			expect(kills).toEqual([[4120, true], [4120, true], [4120, true]]);
			expect(sleeps).toBe(3);
		});

		it("a dead group is contained whatever the receipt carries", async () => {
			const { host, kills } = posixHost();
			host.groupAlive = () => false;
			expect(await containPrevious({ pid: 4120, startedAt: T }, host)).toEqual({ gone: true });
			expect(kills).toEqual([]);
		});

		it("stamps and reads back the identity on POSIX, and nothing on Windows", () => {
			const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
			try {
				writeReceipt(dir, 4120, T, stampOf(4120, posixHost().host));
				expect(readReceipt(dir)).toEqual({ pid: 4120, startedAt: T, ...STAMP });
				expect(stampOf(4120, winHost([]))).toEqual({});
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		it("reads a leader's start from /proc/<pid>/stat, a command with spaces and parens included", () => {
			const stat = `4120 (node (x) y) S 1 4120 4120 0 -1 4194560 100 0 0 0 5 2 0 0 20 0 11 0 88000 1000 50 ${"0 ".repeat(30)}`;
			expect(procStartTime(stat)).toBe(88_000);
			expect(procStartTime("garbage")).toBeNull();
		});
	});
	it("finds a tool whose parent exited, from the tree the last snapshot recorded", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			writeReceipt(dir, 4120, T);
			// While running: harness 4120 -> shell 5000 -> tool 6000.
			await snapshotReceipt(dir, async () => [
				{ pid: 4120, parent: 1, created: T + 50 },
				{ pid: 5000, parent: 4120, created: T + 1_000 },
				{ pid: 6000, parent: 5000, created: T + 2_000 },
			]);
			expect(readReceipt(dir)?.tree).toEqual([
				{ pid: 5000, created: T + 1_000 },
				{ pid: 6000, created: T + 2_000 },
			]);
			// After the crash the harness and the shell are gone; the tool survives.
			const left = treeOf(readReceipt(dir) as never, [
				{ pid: 6000, parent: 5000, created: T + 2_000 },
				{ pid: 6100, parent: 6000, created: T + 9_000 },
			]);
			expect(left.map((p) => p.pid).sort()).toEqual([6000, 6100]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a receipt written late, after PrismaLens was paused, still knows its root and kills it (OBJ-010)", async () => {
		// The agent was born at T; PrismaLens wrote the receipt 20 s later.
		const table: OsProcess[] = [{ pid: 4120, parent: 1, created: T }];
		const host = winHost(table);
		expect(await containPrevious({ pid: 4120, startedAt: T + 20_000 }, host)).toEqual({ gone: true });
		expect(host.killed).toEqual([4120]);
	});

	it("a root pid now held by a younger process claims only the children born before it", () => {
		const all: OsProcess[] = [
			{ pid: 4120, parent: 1, created: T + 600_000 },
			{ pid: 7000, parent: 4120, created: T + 3_000 },
			{ pid: 9000, parent: 4120, created: T + 700_000 },
		];
		expect(treeOf({ pid: 4120, startedAt: T }, all).map((p) => p.pid)).toEqual([7000]);
	});
	it("a snapshot that finishes after the next turn wrote its receipt leaves that receipt alone (OBJ-021)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			writeReceipt(dir, 100, T);
			await snapshotReceipt(dir, async () => {
				clearReceipt(dir);
				writeReceipt(dir, 900, T + 60_000);
				return [{ pid: 100, parent: 1, created: T }];
			});
			expect(readReceipt(dir)).toEqual({ pid: 900, startedAt: T + 60_000 });
			writeReceipt(dir, 900, T + 60_000);
			await snapshotReceipt(dir, async () => [], () => false);
			expect(readReceipt(dir)?.tree).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("recordLeftovers captures the receipt before it is cleared, even when queued behind an earlier pending record", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			const firstList = deferred<OsProcess[]>();
			const firstHost = winHost([]);
			firstHost.list = () => firstList.promise;
			const secondHost = winHost([{ pid: 200, parent: 1, created: T }]);

			writeReceipt(dir, 100, T);
			const first = recordLeftovers(dir, firstHost);
			clearReceipt(dir);

			writeReceipt(dir, 200, T);
			const second = recordLeftovers(dir, secondHost);
			clearReceipt(dir);

			firstList.resolve([{ pid: 100, parent: 1, created: T }]);
			await Promise.all([first, second]);

			expect(JSON.parse(readFileSync(join(dir, "harness.left"), "utf8"))).toEqual({
				root: { pid: 200, startedAt: T },
				members: [{ pid: 200, created: T }],
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("endLeftovers waits for a pending recordLeftovers call before reading harness.left and ending its live members", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			const table: OsProcess[] = [{ pid: 4120, parent: 1, created: T }];
			const pendingList = deferred<OsProcess[]>();
			const recordHost = winHost([]);
			recordHost.list = () => pendingList.promise;
			const endHost = winHost(table);

			writeReceipt(dir, 4120, T);
			const recording = recordLeftovers(dir, recordHost);
			clearReceipt(dir);

			let settled = false;
			const ending = endLeftovers(dir, endHost).then((count) => {
				settled = true;
				return count;
			});
			await Promise.resolve();
			await Promise.resolve();
			expect(settled).toBe(false);
			expect(endHost.killed).toEqual([]);

			pendingList.resolve(table);
			await recording;
			expect(await ending).toBe(1);
			expect(settled).toBe(true);
			expect(endHost.killed).toEqual([4120]);
			expect(existsSync(join(dir, "harness.left"))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("successive recordLeftovers calls for the same runDir complete in call order, so a slower earlier call cannot overwrite a faster later one", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		try {
			const order: string[] = [];
			const firstList = deferred<OsProcess[]>();
			const firstHost = winHost([]);
			firstHost.list = () => firstList.promise;
			const secondHost = winHost([]);

			writeReceipt(dir, 100, T);
			const first = recordLeftovers(dir, firstHost).then(() => {
				order.push("first");
			});
			writeReceipt(dir, 200, T);
			const second = recordLeftovers(dir, secondHost).then(() => {
				order.push("second");
			});

			await Promise.resolve();
			await Promise.resolve();
			expect(order).toEqual([]);

			firstList.resolve([{ pid: 100, parent: 1, created: T }]);
			await Promise.all([first, second]);

			expect(order).toEqual(["first", "second"]);
			expect(existsSync(join(dir, "harness.left"))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("coalescedList gives an idle caller the active call, while callers arriving mid-call share one next call and never get the in-flight result", async () => {
		const first = deferred<OsProcess[]>();
		const second = deferred<OsProcess[]>();
		const list = vi
			.fn<() => Promise<OsProcess[]>>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const coalesced = coalescedList(list);

		const c1 = coalesced();
		const c2 = coalesced();
		const c3 = coalesced();
		expect(list).toHaveBeenCalledTimes(1);

		const snap1: OsProcess[] = [{ pid: 1, parent: 0, created: T }];
		const snap2: OsProcess[] = [{ pid: 2, parent: 0, created: T + 10 }];
		first.resolve(snap1);
		expect(await c1).toEqual(snap1);
		await Promise.resolve();
		expect(list).toHaveBeenCalledTimes(2);

		second.resolve(snap2);
		expect(await Promise.all([c2, c3])).toEqual([snap2, snap2]);
		expect(list).toHaveBeenCalledTimes(2);
	});

	it("coalescedList rejects all sharers of a failing call without blocking the next call", async () => {
		const first = deferred<OsProcess[]>();
		const second = deferred<OsProcess[]>();
		const thirdResult: OsProcess[] = [{ pid: 3, parent: 0, created: T + 20 }];
		const list = vi
			.fn<() => Promise<OsProcess[]>>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise)
			.mockResolvedValueOnce(thirdResult);
		const coalesced = coalescedList(list);

		const c1 = coalesced();
		const c2 = coalesced();
		const c3 = coalesced();

		first.reject(new Error("first failed"));
		await expect(c1).rejects.toThrow("first failed");
		expect(list).toHaveBeenCalledTimes(2);

		second.reject(new Error("second failed"));
		await expect(c2).rejects.toThrow("second failed");
		await expect(c3).rejects.toThrow("second failed");

		expect(await coalesced()).toEqual(thirdResult);
		expect(list).toHaveBeenCalledTimes(3);
	});

	it("coalescedList never runs two list calls at once when a caller resumes from the first call and immediately asks while a queued call is about to start", async () => {
		const snap1: OsProcess[] = [{ pid: 1, parent: 0, created: T }];
		const snap2: OsProcess[] = [{ pid: 2, parent: 0, created: T + 10 }];
		const snap3: OsProcess[] = [{ pid: 3, parent: 0, created: T + 20 }];
		const pending = [
			deferred<OsProcess[]>(),
			deferred<OsProcess[]>(),
			deferred<OsProcess[]>(),
		];
		let calls = 0;
		let inFlight = 0;
		let maxInFlight = 0;
		const coalesced = coalescedList(() => {
			const entry = pending[calls] ?? deferred<OsProcess[]>();
			calls++;
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			return entry.promise.finally(() => {
				inFlight--;
			});
		});

		const a = coalesced();
		const b = coalesced();
		pending[0].resolve(snap1);
		expect(await a).toEqual(snap1);
		const c = coalesced();

		pending[1].resolve(snap2);
		pending[2].resolve(snap3);
		const [bResult, cResult] = await Promise.all([b, c]);
		expect(maxInFlight).toBe(1);
		expect(calls).toBe(2);
		expect(bResult).toEqual(snap2);
		expect(cResult).toEqual(snap2);
	});
});

describe("watchReceipt", () => {
	const table: OsProcess[] = [
		{ pid: 4120, parent: 1, created: T + 50 },
		{ pid: 5000, parent: 4120, created: T + 1_000 },
	];

	it("records the tree at once, before the first interval has passed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		let stop = () => {};
		try {
			writeReceipt(dir, 4120, T);
			stop = watchReceipt(dir, async () => table, 60_000);
			await vi.advanceTimersByTimeAsync(0);
			expect(readReceipt(dir)?.tree).toEqual([{ pid: 5000, created: T + 1_000 }]);
		} finally {
			stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("off Windows, returns at once only when given no list", async () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
		const dir = mkdtempSync(join(tmpdir(), "pl-receipt-"));
		const stops: (() => void)[] = [];
		try {
			Object.defineProperty(process, "platform", { ...platform, value: "linux" });
			writeReceipt(dir, 4120, T);
			stops.push(watchReceipt(dir));
			expect(vi.getTimerCount()).toBe(0);
			stops.push(watchReceipt(dir, async () => table, 60_000));
			expect(vi.getTimerCount()).toBe(1);
			await vi.advanceTimersByTimeAsync(0);
			expect(readReceipt(dir)?.tree).toEqual([{ pid: 5000, created: T + 1_000 }]);
		} finally {
			Object.defineProperty(process, "platform", platform);
			for (const stop of stops) stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
