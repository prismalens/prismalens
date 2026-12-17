// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
	rename: vi.fn(),
	unlink: vi.fn(),
	rmdir: vi.fn(),
	rm: vi.fn(),
	renameSync: vi.fn(),
	unlinkSync: vi.fn(),
	rmdirSync: vi.fn(),
	rmSync: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({
	rename: fs.rename,
	unlink: fs.unlink,
	rmdir: fs.rmdir,
	rm: fs.rm,
}));
vi.mock("node:fs", () => ({
	renameSync: fs.renameSync,
	unlinkSync: fs.unlinkSync,
	rmdirSync: fs.rmdirSync,
	rmSync: fs.rmSync,
}));

import * as held from "./held-files.js";

const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value });
const failure = (code: string) => Object.assign(new Error(code), { code });

const OPS = [
	["rename", ["a", "b"]],
	["unlink", ["a"]],
	["rmdir", ["a"]],
] as const;
const RETRYABLE = ["EBUSY", "EPERM", "EACCES"];
const WAITS = [100, 300, 600, 1000, 1500];

beforeEach(() => {
	for (const fn of Object.values(fs)) fn.mockReset();
	setPlatform("win32");
});
afterEach(() => {
	vi.useRealTimers();
	Object.defineProperty(process, "platform", platform);
});

/** Every code for a rename, and one for each other operation. */
const HELD = [
	...RETRYABLE.map((code) => [...OPS[0], code] as const),
	...OPS.slice(1).map(([op, args]) => [op, args, "EPERM"] as const),
];
describe.each(HELD)(
	"%s on win32 after %s",
	{ timeout: 10_000 },
	(op, args, code) => {
		it("retries a held file once, then succeeds", async () => {
			vi.useFakeTimers();
			fs[op].mockRejectedValueOnce(failure(code)).mockResolvedValue(undefined);
			const done = held[op](...(args as [string, string]));
			await vi.advanceTimersByTimeAsync(100);
			await expect(done).resolves.toBeUndefined();
			expect(fs[op]).toHaveBeenCalledTimes(2);
			expect(fs[op]).toHaveBeenLastCalledWith(...args);
		});

		it("retries synchronously once, then succeeds", () => {
			fs[`${op}Sync`].mockImplementationOnce(() => {
				throw failure(code);
			});
			held[`${op}Sync`](...(args as [string, string]));
			expect(fs[`${op}Sync`]).toHaveBeenCalledTimes(2);
		});

		it("gives up after six calls at 100, 200, 300, 400 and 500 ms, with the original error", async () => {
			vi.useFakeTimers();
			const err = failure(code);
			fs[op].mockRejectedValue(err);
			const done = held[op](...(args as [string, string]));
			const outcome = expect(done).rejects.toBe(err);
			let at = 0;
			for (const [i, wait] of WAITS.entries()) {
				await vi.advanceTimersByTimeAsync(wait - 1 - at);
				expect(fs[op]).toHaveBeenCalledTimes(i + 1);
				await vi.advanceTimersByTimeAsync(1);
				expect(fs[op]).toHaveBeenCalledTimes(i + 2);
				at = wait;
			}
			await outcome;
		});

		it("gives up synchronously after six calls, with the original error", () => {
			const err = failure(code);
			fs[`${op}Sync`].mockImplementation(() => {
				throw err;
			});
			expect(() => held[`${op}Sync`](...(args as [string, string]))).toThrow(err);
			expect(fs[`${op}Sync`]).toHaveBeenCalledTimes(6);
		});
	},
);

describe.each(OPS)("%s not retried", (op, args) => {
	it.each([
		["win32", "ENOENT"],
		["linux", "EPERM"],
		["darwin", "EBUSY"],
	])("on %s with %s", async (os, code) => {
		setPlatform(os);
		const err = failure(code);
		fs[op].mockRejectedValue(err);
		fs[`${op}Sync`].mockImplementation(() => {
			throw err;
		});
		await expect(held[op](...(args as [string, string]))).rejects.toBe(err);
		expect(() => held[`${op}Sync`](...(args as [string, string]))).toThrow(err);
		expect(fs[op]).toHaveBeenCalledTimes(1);
		expect(fs[`${op}Sync`]).toHaveBeenCalledTimes(1);
	});
});

describe.each([
	["win32", undefined, { maxRetries: 5 }],
	["win32", { force: true }, { force: true, maxRetries: 5 }],
	["win32", { maxRetries: 2 }, { maxRetries: 2 }],
	["linux", undefined, { maxRetries: 0 }],
	["linux", { recursive: true }, { recursive: true, maxRetries: 0 }],
	["linux", { maxRetries: 3 }, { maxRetries: 3 }],
])("rm and rmSync on %s with %j", (os, given, passed) => {
	it(`pass ${JSON.stringify(passed)} to node's own`, async () => {
		setPlatform(os);
		await held.rm("p", given);
		held.rmSync("p", given);
		expect(fs.rm).toHaveBeenCalledWith("p", passed);
		expect(fs.rmSync).toHaveBeenCalledWith("p", passed);
	});
});
