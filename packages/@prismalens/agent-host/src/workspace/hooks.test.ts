// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHook } from "./hooks.js";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: spawnMock,
}));

// Fake timers leave node:timers/promises real, so it is rebuilt on the global setTimeout.
vi.mock("node:timers/promises", async (importOriginal) => {
	const setTimeoutOnGlobal = <T>(
		ms?: number,
		value?: T,
		options?: { signal?: AbortSignal },
	) =>
		new Promise<T | undefined>((resolve, reject) => {
			const signal = options?.signal;
			if (signal?.aborted) return reject(signal.reason);
			const timer = setTimeout(() => resolve(value), ms);
			signal?.addEventListener("abort", () => {
				clearTimeout(timer);
				reject(signal.reason);
			});
		});
	const real = await importOriginal<typeof import("node:timers/promises")>();
	return {
		...real,
		default: { ...real, setTimeout: setTimeoutOnGlobal },
		setTimeout: setTimeoutOnGlobal,
	};
});

// The full path: a bare name could start a program from the workspace's own folder.
const TASKKILL = `${process.env.SystemRoot}\\System32\\taskkill.exe`;
const PID = 424_242;
const TRIGGER_MS = 1_000;
const NEVER_MS = 60_000;

const pipe = () => Object.assign(new PassThrough(), { unref: () => {} });

/** A hook child that ignores every kill: no exit, no close, pipes left open. */
const stuckChild = () =>
	Object.assign(new EventEmitter(), {
		pid: PID,
		exitCode: null,
		signalCode: null,
		kill: vi.fn(() => true),
		unref: () => {},
		stdout: pipe(),
		stderr: pipe(),
	});

describe("runHook on a process that survives the kill", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		// No real pid is ever signalled.
		vi.spyOn(process, "kill").mockImplementation(() => true);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		spawnMock.mockReset();
	});

	const causes = [
		{ cause: "abort", status: "aborted", silenceMs: NEVER_MS, capMs: NEVER_MS },
		{ cause: "silence", status: "silent", silenceMs: TRIGGER_MS, capMs: NEVER_MS },
		{ cause: "the cap", status: "capped", silenceMs: NEVER_MS, capMs: TRIGGER_MS },
	];
	const cases = causes.flatMap((c) => [
		{ ...c, taskkill: "never exits", taskkillExits: false },
		{ ...c, taskkill: "exits 0", taskkillExits: true },
	]);

	it.each(cases)(
		"settles as $status between 10 000 and 10 500 ms after $cause, taskkill $taskkill",
		async ({ cause, status, silenceMs, capMs, taskkillExits }) => {
			const child = stuckChild();
			spawnMock.mockImplementation((command: string) => {
				if (command !== TASKKILL) return child;
				const killer = Object.assign(new EventEmitter(), {
					unref: () => {},
					kill: () => true,
				});
				if (taskkillExits) {
					setTimeout(() => {
						killer.emit("exit", 0, null);
						killer.emit("close", 0, null);
					}, 0);
				}
				return killer;
			});
			const killAttempts = () =>
				process.platform === "win32"
					? spawnMock.mock.calls.filter(([command]) => command === TASKKILL)
					: vi.mocked(process.kill).mock.calls;
			const expectedAttempt =
				process.platform === "win32"
					? [
							TASKKILL,
							expect.arrayContaining([String(PID)]),
							expect.anything(),
						]
					: [-PID, "SIGKILL"];

			const abort = new AbortController();
			const settled = vi.fn();
			const run = runHook("hook-command", {
				cwd: process.cwd(),
				env: {},
				silenceMs,
				capMs,
				signal: abort.signal,
			});
			void run.then(settled, settled);
			child.stdout.write("partial\n");

			await vi.advanceTimersByTimeAsync(TRIGGER_MS - 1);
			expect(killAttempts()).toEqual([]);
			await vi.advanceTimersByTimeAsync(1);
			if (cause === "abort") abort.abort();
			await vi.advanceTimersByTimeAsync(0);
			expect(killAttempts()).toEqual([expectedAttempt]);

			await vi.advanceTimersByTimeAsync(9_999);
			expect(settled).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(501);
			expect(settled.mock.calls).toEqual([
				[{ status, exitCode: null, output: "partial\n" }],
			]);
		},
	);
});
