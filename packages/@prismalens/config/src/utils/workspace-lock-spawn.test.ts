// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Passes every call through and records it, so a test can name what a lock operation started.
const spawned = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const track =
		<F extends (...args: never[]) => unknown>(name: string, fn: F) =>
		(...args: Parameters<F>): ReturnType<F> => {
			spawned.calls.push(`${name} ${String(args[0])}`);
			return fn(...args) as ReturnType<F>;
		};
	return {
		...actual,
		execFileSync: track("execFileSync", actual.execFileSync),
		execSync: track("execSync", actual.execSync),
		spawnSync: track("spawnSync", actual.spawnSync),
		spawn: track("spawn", actual.spawn),
	};
});

import { spawnSync } from "node:child_process";
import { WORKSPACE_LOCK_FILE } from "./workspace-lock.js";

/** The lock module with no start token cached, as in a process that has not yet taken a lock. */
const freshLock = async () => {
	vi.resetModules();
	return import("./workspace-lock.js");
};

const workspace = () => mkdtempSync(join(tmpdir(), "pl-lock-spawn-"));
const lockIn = (dir: string) => join(dir, WORKSPACE_LOCK_FILE);

describe("a lock spawns no child process when its record carries no start token (#1356)", () => {
	beforeEach(() => {
		spawned.calls.length = 0;
	});

	it("taking a free workspace, then releasing it, starts no child process", async () => {
		const { acquireWorkspaceLock } = await freshLock();
		const dir = workspace();
		const release = acquireWorkspaceLock(dir, { port: 3181 });
		release();
		expect(spawned.calls).toEqual([]);
	});

	it("taking over a token-less lock whose pid is gone starts no child process, and writes this pid", async () => {
		const { acquireWorkspaceLock } = await freshLock();
		const dir = workspace();
		const dead = spawnSync(process.execPath, ["-e", ""]).pid as number;
		writeFileSync(
			lockIn(dir),
			JSON.stringify({ pid: dead, port: 3001, startedAt: "then" }),
		);
		spawned.calls.length = 0;
		const release = acquireWorkspaceLock(dir, { port: 3182 });
		expect(JSON.parse(readFileSync(lockIn(dir), "utf8")).pid).toBe(process.pid);
		release();
		expect(spawned.calls).toEqual([]);
	});

	it("a token-less lock held by a live pid reads held, and refuses a second acquire, with no child process", async () => {
		const {
			acquireWorkspaceLock,
			readWorkspaceLockState,
			WorkspaceLockedError,
		} = await freshLock();
		const dir = workspace();
		const owner = {
			pid: process.ppid,
			port: 3183,
			startedAt: new Date().toISOString(),
		};
		writeFileSync(lockIn(dir), JSON.stringify(owner));
		expect(readWorkspaceLockState(dir)).toEqual({ kind: "held", owner });
		expect(() => acquireWorkspaceLock(dir, { port: 3184 })).toThrow(
			WorkspaceLockedError,
		);
		expect(spawned.calls).toEqual([]);
	});
});
