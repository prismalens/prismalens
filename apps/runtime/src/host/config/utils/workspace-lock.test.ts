// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn, spawnSync } from "node:child_process";
import fs, {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ownProcessStart, processStart } from "./process-start.js";

vi.mock("./process-start.js", async (importOriginal) => {
	const real = await importOriginal<typeof import("./process-start.js")>();
	return { ...real, processStart: vi.fn(real.processStart) };
});
import {
	acquireWorkspaceLock,
	MALFORMED_GRACE_MS,
	markWorkspaceStarted,
	readWorkspaceLock,
	readWorkspaceLockState,
	WORKSPACE_LOCK_FILE,
	WorkspaceLockedError,
} from "./workspace-lock.js";

/** A cold Windows runner's first PowerShell can outlast the reader's own 5 s timeout. */
const POWERSHELL_TEST_TIMEOUT_MS = 90_000;

const deadPid = (): number => {
	const child = spawnSync(process.execPath, ["-e", ""]);
	return child.pid as number;
};

const workspace = () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-lock-"));
	mkdirSync(join(dir, "run"));
	return dir;
};
const take = (dir: string, port = 3001) => acquireWorkspaceLock(dir, { port });
const lockIn = (dir: string) => join(dir, WORKSPACE_LOCK_FILE);

/** Backdate a file so a grace period has elapsed. */
function age(path: string, ms: number): void {
	const when = new Date(Date.now() - ms);
	utimesSync(path, when, when);
}

describe("workspace lock (#605 edge 5)", () => {
	it("takes an unlocked workspace, records pid/port/startedAt, and releases it", () => {
		const dir = workspace();
		const release = take(dir, 3161);
		// The whole record, because a launcher reads it: #662 / the Electron
		// attach path needs the port, not just proof that someone holds it.
		const written = JSON.parse(readFileSync(lockIn(dir), "utf8"));
		expect(Object.keys(written).sort()).toEqual([
			"pid",
			"port",
			"processStart",
			"startedAt",
		]);
		expect(written.processStart).toBe(ownProcessStart());
		expect(written.processStart).toMatch(/^(ticks|ms):\d+$/);
		expect(written.pid).toBe(process.pid);
		expect(written.port).toBe(3161);
		expect(Date.parse(written.startedAt)).not.toBeNaN();
		expect(readWorkspaceLock(dir)?.pid).toBe(process.pid);
		expect(readWorkspaceLock(dir)?.port).toBe(3161);
		release();
		expect(existsSync(lockIn(dir))).toBe(false);
		expect(readWorkspaceLock(dir)).toBe(null);
	});

	it("records the bind host when given, and a 0.5.0 lock without one still parses (#763)", () => {
		const dir = workspace();
		const release = acquireWorkspaceLock(dir, { port: 6473, host: "0.0.0.0" });
		expect(readWorkspaceLock(dir)?.host).toBe("0.0.0.0");
		release();
		writeFileSync(
			lockIn(dir),
			JSON.stringify({
				pid: process.pid,
				port: 3001,
				startedAt: new Date().toISOString(),
			}),
		);
		expect(readWorkspaceLock(dir)).toMatchObject({ port: 3001 });
		expect(readWorkspaceLock(dir)?.host).toBeUndefined();
		unlinkSync(lockIn(dir));
	});

	it("stops saying it is starting while the lock file is held open", () => {
		const dir = workspace();
		const release = acquireWorkspaceLock(dir, { port: 3162, starting: true });
		const starting = JSON.parse(readFileSync(lockIn(dir), "utf8"));
		expect(starting).toMatchObject({ pid: process.pid, port: 3162, starting: true });
		const open = openSync(lockIn(dir), "r");
		try {
			markWorkspaceStarted();
			// The file already open is the lock itself: replacing it is what Windows refuses.
			const { starting: _, ...serving } = starting;
			expect(JSON.parse(readFileSync(open, "utf8"))).toEqual(serving);
			expect(readWorkspaceLock(dir)).toEqual(serving);
		} finally {
			closeSync(open);
			release();
		}
		expect(existsSync(lockIn(dir))).toBe(false);
	});

	it("writes the whole record when the disk takes only part of a write", () => {
		const dir = workspace();
		const release = acquireWorkspaceLock(dir, { port: 3163, starting: true });
		const { starting: _, ...serving } = JSON.parse(readFileSync(lockIn(dir), "utf8"));
		const write = fs.writeSync as (fd: number, data: Buffer, from: number, length: number, at: number) => number;
		const partly = vi
			.spyOn(fs, "writeSync")
			.mockImplementation(((fd: number, data: Buffer, from: number, length: number, at: number) =>
				write(fd, data, from, Math.min(length, 10), at)) as typeof fs.writeSync);
		syncBuiltinESMExports();
		try {
			markWorkspaceStarted();
		} finally {
			partly.mockRestore();
			syncBuiltinESMExports();
		}
		expect(readWorkspaceLock(dir)).toEqual(serving);
		expect(serving.port).toBe(3163);
		release();
	});

	it("refuses a workspace held by another live process", () => {
		const dir = workspace();
		// The parent of this test runner is alive and is not us.
		const owner = {
			pid: process.ppid,
			port: 3162,
			startedAt: new Date().toISOString(),
		};
		writeFileSync(lockIn(dir), JSON.stringify(owner));
		expect(() => take(dir)).toThrow(WorkspaceLockedError);
		expect(() => take(dir)).toThrow(`pid ${process.ppid}`);
		// The refusal names where the owner is listening, and where the lock is.
		expect(() => take(dir)).toThrow("port 3162");
		expect(() => take(dir)).toThrow(lockIn(dir));
	});

	it("takes over a stale lock whose pid is gone", () => {
		const dir = workspace();
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "then" }),
		);
		const release = take(dir);
		expect(readWorkspaceLock(dir)?.pid).toBe(process.pid);
		release();
	});

	// #662 review: `open("wx")` then `write` leaves the file empty for an instant.
	// Reading that as "stale" let a second process delete a LIVE lock, which is
	// the one thing this lock exists to prevent.
	it("refuses a lock that is unreadable but freshly created", () => {
		const dir = workspace();
		writeFileSync(lockIn(dir), "");
		expect(() => take(dir)).toThrow(/cannot be read yet/i);
		expect(readFileSync(lockIn(dir), "utf8")).toBe("");
	});

	it("takes over an unreadable lock only once the grace has passed", () => {
		const dir = workspace();
		writeFileSync(lockIn(dir), "not json");
		age(lockIn(dir), MALFORMED_GRACE_MS + 60_000);
		const release = take(dir);
		expect(readWorkspaceLock(dir)?.pid).toBe(process.pid);
		release();
	});

	it("never leaves the lock file empty, so no reader can mistake it for stale", () => {
		const dir = workspace();
		const release = take(dir);
		expect(readFileSync(lockIn(dir), "utf8").length).toBeGreaterThan(0);
		expect(readWorkspaceLockState(dir).kind).toBe("held");
		release();
	});

	it("does not reclaim while another process holds the steal lock", () => {
		const dir = workspace();
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "then" }),
		);
		// A concurrent reclaimer is inside its critical section.
		writeFileSync(`${lockIn(dir)}.steal`, "");

		expect(() => take(dir)).toThrow(/reclaiming/i);
	});

	// #662 review (claude lane): a SIGKILL inside the microseconds the `.steal`
	// sidecar is held used to orphan it forever, and every later boot refused
	// with "Another process is reclaiming…" naming only the main lock.
	/**
	 * An orphaned sidecar is surfaced, never seized. Taking it over means
	 * `unlink` then `open("wx")`, and two processes that both judge the same
	 * sidecar orphaned can both succeed — the second unlink removes the first
	 * one's new file. So the refusal has to name the file instead.
	 */
	it("names an orphaned .steal sidecar and refuses, rather than seizing it", () => {
		const dir = workspace();
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "then" }),
		);
		const stealPath = `${lockIn(dir)}.steal`;
		writeFileSync(
			stealPath,
			JSON.stringify({ pid: deadPid(), startedAt: "t" }),
		);

		expect(() => take(dir, 3164)).toThrow(/was interrupted/i);
		expect(() => take(dir, 3164)).toThrow(stealPath);
		// Untouched: only an operator removes it.
		expect(existsSync(stealPath)).toBe(true);

		// And once it is gone, the stale main lock is reclaimed normally.
		unlinkSync(stealPath);
		const release = take(dir, 3164);
		expect(readWorkspaceLock(dir)?.pid).toBe(process.pid);
		release();
	});

	it("leaves a .steal sidecar alone while its recorder is alive", () => {
		const dir = workspace();
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "then" }),
		);
		// The parent of this test runner is alive and is not us.
		writeFileSync(
			`${lockIn(dir)}.steal`,
			JSON.stringify({ pid: process.ppid, startedAt: "now" }),
		);

		expect(() => take(dir)).toThrow(/reclaiming/i);
		// The refusal names the file an operator would actually have to remove.
		expect(() => take(dir)).toThrow(`${lockIn(dir)}.steal`);
	});

	it("distinguishes a fresh unreadable .steal from one past the grace", () => {
		const dir = workspace();
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "then" }),
		);
		const stealPath = `${lockIn(dir)}.steal`;
		writeFileSync(stealPath, "");

		// Fresh and unreadable: no evidence it is dead, so it reads as held.
		expect(() => take(dir)).toThrow(/Retry in a few seconds/i);

		// Past the grace it is reported as an orphan — still not seized.
		age(stealPath, MALFORMED_GRACE_MS + 60_000);
		expect(() => take(dir)).toThrow(/was interrupted/i);
		expect(existsSync(stealPath)).toBe(true);
	});

	it("classifies the states it acts on", () => {
		const dir = workspace();
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "free" });

		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "t" }),
		);
		expect(readWorkspaceLockState(dir).kind).toBe("stale");

		writeFileSync(lockIn(dir), "{}");
		expect(readWorkspaceLockState(dir).kind).toBe("unreadable");

		// A record missing the port is not an owner record, so it is not
		// trusted and not acted on until the grace has passed.
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: process.pid, startedAt: "t" }),
		);
		expect(readWorkspaceLockState(dir).kind).toBe("unreadable");
	});
});

// #1356: a pid the OS handed to an unrelated process after the owner died.
describe("a lock whose pid was reused (#1356)", {
	timeout: POWERSHELL_TEST_TIMEOUT_MS,
}, () => {
	const children: ReturnType<typeof spawn>[] = [];
	// Warm PowerShell, so a reader's null below is its answer, not its 5 s timeout.
	beforeAll(() => {
		const warmed = [1, 2, 3, 4].some(() => processStart(process.pid) !== null);
		expect(warmed).toBe(true);
	}, POWERSHELL_TEST_TIMEOUT_MS);
	afterEach(() => {
		vi.useRealTimers();
		for (const c of children.splice(0)) c.kill();
	});
	const livePid = (): number => {
		const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
			stdio: "ignore",
			windowsHide: true,
		});
		children.push(child);
		return child.pid as number;
	};
	const liveChild = (): { pid: number; token: string } => {
		const pid = livePid();
		const token = processStart(pid);
		if (token === null) throw new Error(`cannot read the start of pid ${pid}`);
		return { pid, token };
	};
	/** The same kind of token, for a process that started later: ticks + 1, or ms + `msLater`. */
	const shifted = (token: string, msLater: number): string => {
		const [kind, value] = token.split(":");
		return `${kind}:${Number(value) + (kind === "ticks" ? 1 : msLater)}`;
	};
	const lockFor = (
		dir: string,
		pid: number,
		extra: { processStart?: string; startedAt?: string },
	): {
		pid: number;
		port: number;
		startedAt: string;
		processStart?: string;
	} => {
		const owner = {
			pid,
			port: 3170,
			startedAt: new Date().toISOString(),
			...extra,
		};
		writeFileSync(lockIn(dir), JSON.stringify(owner));
		return owner;
	};
	/** The refusal `take` throws, as its class name and exact message. */
	const refusal = (dir: string): [string, string] => {
		try {
			take(dir);
		} catch (e) {
			return [(e as Error).name, (e as Error).message];
		}
		throw new Error("acquireWorkspaceLock did not refuse");
	};
	const stealPathOf = (dir: string): string => `${lockIn(dir)}.steal`;
	const deadLock = (dir: string): void =>
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: deadPid(), port: 3001, startedAt: "then" }),
		);

	it("reads stale for a live pid whose recorded start differs from its own", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		const owner = lockFor(dir, pid, { processStart: shifted(token, 60_000) });
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "stale", owner });
		expect(readWorkspaceLock(dir)).toBe(null);
	});

	it("is taken over by acquireWorkspaceLock, which rewrites the lock with this pid and its own start", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		lockFor(dir, pid, { processStart: shifted(token, 60_000) });
		const release = take(dir, 3171);
		expect(readWorkspaceLock(dir)).toMatchObject({
			pid: process.pid,
			port: 3171,
			processStart: ownProcessStart(),
		});
		release();
	});

	it("reads held for a live pid whose recorded start is its own", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		const owner = lockFor(dir, pid, { processStart: token });
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
	});

	it("reads held for a live pid in a lock written before processStart existed", () => {
		const dir = workspace();
		const pid = livePid();
		const owner = lockFor(dir, pid, {});
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
	});

	// CodeRabbit r4881001875: a truthy non-string used to throw in sameProcess and read as unreadable.
	it.each([
		["123", 123],
		["true", true],
		["{}", {}],
	])("a lock with a live pid and a non-string processStart reads held, for %s", (_label, value) => {
		const dir = workspace();
		const pid = livePid();
		const owner = { pid, port: 3170, startedAt: "now", processStart: value };
		writeFileSync(lockIn(dir), JSON.stringify(owner));
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
	});

	it("acquireWorkspaceLock refuses a live owner's lock with a non-string processStart, even after the malformed grace has passed", () => {
		const dir = workspace();
		const pid = livePid();
		const content = JSON.stringify({
			pid,
			port: 3170,
			startedAt: "now",
			processStart: 123,
		});
		writeFileSync(lockIn(dir), content);
		age(lockIn(dir), MALFORMED_GRACE_MS + 60_000);
		expect(refusal(dir)[0]).toBe("WorkspaceLockedError");
		expect(readFileSync(lockIn(dir), "utf8")).toBe(content);
	});

	it("reads held for a live pid when the recorded start is a kind this platform does not read", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		const otherKind = token.startsWith("ticks:") ? "ms:1" : "ticks:1";
		const owner = lockFor(dir, pid, { processStart: otherKind });
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
	});

	it.skipIf(process.platform === "linux").each([
		[2_000, "held"],
		[-2_000, "held"],
		[2_001, "stale"],
		[-2_001, "stale"],
	] as const)(
		"reads a recorded start %i ms off the process's own as %s (skipped on Linux: its token is exact ticks, the 1-tick case is in the stale test above)",
		(offset, kind) => {
			const dir = workspace();
			const { pid, token } = liveChild();
			const owner = lockFor(dir, pid, { processStart: shifted(token, offset) });
			expect(readWorkspaceLockState(dir)).toEqual({ kind, owner });
		},
	);

	it("reads held, and refuses a second acquire, when the wall clock was an hour behind at the stamp", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		const startedAt = new Date(Date.now() - 3_600_000).toISOString();
		const owner = lockFor(dir, pid, { processStart: token, startedAt });
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
		expect(refusal(dir)).toEqual([
			"WorkspaceLockedError",
			`Another PrismaLens process (pid ${pid}, port 3170, started ${startedAt}) is using this workspace. Stop it first, or use --home for a separate one. Lock: ${lockIn(dir)}`,
		]);
		expect(readWorkspaceLock(dir)).toEqual(owner);
	});

	it("reads held, and refuses a second acquire, after the wall clock jumps an hour forward past the stamp", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		const owner = lockFor(dir, pid, { processStart: token });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 3_600_000);
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
		expect(() => take(dir)).toThrow(WorkspaceLockedError);
		expect(readWorkspaceLock(dir)).toEqual(owner);
	});

	it("reads held, and refuses a second acquire, after the wall clock jumps an hour back before the stamp", () => {
		const dir = workspace();
		const { pid, token } = liveChild();
		const owner = lockFor(dir, pid, { processStart: token });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() - 3_600_000);
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
		expect(() => take(dir)).toThrow(WorkspaceLockedError);
		expect(readWorkspaceLock(dir)).toEqual(owner);
	});

	it("reports a .steal sidecar as interrupted when its holder is a reused pid, and does not seize it", () => {
		const dir = workspace();
		deadLock(dir);
		const { pid, token } = liveChild();
		const sidecar = JSON.stringify({
			pid,
			startedAt: new Date().toISOString(),
			processStart: shifted(token, 60_000),
		});
		writeFileSync(stealPathOf(dir), sidecar);
		expect(refusal(dir)).toEqual([
			"WorkspaceLockedError",
			`A previous reclaim of the workspace lock was interrupted and left ${stealPathOf(dir)} behind. No process holds it. Remove that file, then start again.`,
		]);
		expect(readFileSync(stealPathOf(dir), "utf8")).toBe(sidecar);
	});

	it("reports a .steal sidecar as held while its holder's recorded start is its own", () => {
		const dir = workspace();
		deadLock(dir);
		const { pid, token } = liveChild();
		const sidecar = JSON.stringify({
			pid,
			startedAt: new Date().toISOString(),
			processStart: token,
		});
		writeFileSync(stealPathOf(dir), sidecar);
		expect(refusal(dir)).toEqual([
			"WorkspaceLockedError",
			`Another process is reclaiming the workspace lock at ${lockIn(dir)}. Retry in a few seconds. If this persists with no PrismaLens running, remove ${stealPathOf(dir)}.`,
		]);
		expect(readFileSync(stealPathOf(dir), "utf8")).toBe(sidecar);
	});

	it("reports a .steal sidecar without processStart as held while its pid is alive", () => {
		const dir = workspace();
		deadLock(dir);
		const pid = livePid();
		writeFileSync(
			stealPathOf(dir),
			JSON.stringify({ pid, startedAt: new Date().toISOString() }),
		);
		expect(refusal(dir)).toEqual([
			"WorkspaceLockedError",
			`Another process is reclaiming the workspace lock at ${lockIn(dir)}. Retry in a few seconds. If this persists with no PrismaLens running, remove ${stealPathOf(dir)}.`,
		]);
	});
});

describe("a lock whose owner's start cannot be read", () => {
	const unreadable = () => vi.mocked(processStart).mockReturnValueOnce(null);
	const lockFor = (dir: string, pid: number): void =>
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid, port: 3180, startedAt: "now", processStart: "ms:1000000" }),
		);

	it("reads held, and acquireWorkspaceLock refuses it, while its pid is a live other process", () => {
		const dir = workspace();
		lockFor(dir, process.ppid);
		unreadable();
		expect(readWorkspaceLockState(dir).kind).toBe("held");
		unreadable();
		expect(() => take(dir)).toThrow(WorkspaceLockedError);
		expect(JSON.parse(readFileSync(lockIn(dir), "utf8")).pid).toBe(process.ppid);
	});
});
