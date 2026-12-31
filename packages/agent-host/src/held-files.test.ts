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

const thrownBy = (run: () => void): unknown => {
	try {
		run();
	} catch (error) {
		return error;
	}
	return undefined;
};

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
			expect(fs[`${op}Sync`].mock.calls).toEqual([args, args]);
		});

		it("gives up after six calls at 100, 200, 300, 400 and 500 ms, with the original error", async () => {
			vi.useFakeTimers();
			const err = failure(code);
			fs[op].mockRejectedValue(err);
			const done = held[op](...(args as [string, string]));
			const outcome = expect(done).rejects.toBe(err);
			let at = 0;
			const seen: number[] = [];
			for (const wait of WAITS) {
				await vi.advanceTimersByTimeAsync(wait - 1 - at);
				seen.push(fs[op].mock.calls.length);
				await vi.advanceTimersByTimeAsync(1);
				seen.push(fs[op].mock.calls.length);
				at = wait;
			}
			await outcome;
			expect(seen).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5, 6]);
			expect(fs[op].mock.calls).toEqual(Array(6).fill(args));
		});

		it("gives up synchronously after six calls, with the original error", () => {
			const err = failure(code);
			fs[`${op}Sync`].mockImplementation(() => {
				throw err;
			});
			expect(thrownBy(() => held[`${op}Sync`](...(args as [string, string])))).toBe(err);
			expect(fs[`${op}Sync`].mock.calls).toEqual(Array(6).fill(args));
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
		expect(thrownBy(() => held[`${op}Sync`](...(args as [string, string])))).toBe(err);
		expect(fs[op].mock.calls).toEqual([args]);
		expect(fs[`${op}Sync`].mock.calls).toEqual([args]);
	});
});

describe("rm and rmSync on win32", () => {
	const opts = { recursive: true, force: true };

	it.each(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY", "EMFILE", "ENFILE"])("retry %s, then succeed", async (code) => {
		fs.rm.mockRejectedValueOnce(failure(code)).mockResolvedValue(undefined);
		fs.rmSync.mockImplementationOnce(() => {
			throw failure(code);
		});
		await held.rm("p", opts);
		held.rmSync("p", opts);
		expect(fs.rm.mock.calls).toEqual([["p", opts], ["p", opts]]);
		expect(fs.rmSync.mock.calls).toEqual([["p", opts], ["p", opts]]);
	});

	it("take the caller's own count and delay, not Node's on top, then throw the original error", async () => {
		const err = failure("EPERM");
		fs.rm.mockRejectedValue(err);
		fs.rmSync.mockImplementation(() => {
			throw err;
		});
		const given = { ...opts, maxRetries: 2, retryDelay: 1 };
		await expect(held.rm("p", given)).rejects.toBe(err);
		expect(thrownBy(() => held.rmSync("p", given))).toBe(err);
		expect(fs.rm.mock.calls).toEqual(Array(3).fill(["p", opts]));
		expect(fs.rmSync.mock.calls).toEqual(Array(3).fill(["p", opts]));
	});
});

it("rm and rmSync off win32 pass the caller's options to Node and do not retry", async () => {
	setPlatform("linux");
	const given = { recursive: true, maxRetries: 3 };
	const err = failure("EPERM");
	fs.rm.mockRejectedValue(err);
	fs.rmSync.mockImplementation(() => {
		throw err;
	});
	await expect(held.rm("p", given)).rejects.toBe(err);
	expect(thrownBy(() => held.rmSync("p", given))).toBe(err);
	expect(fs.rm.mock.calls).toEqual([["p", given]]);
	expect(fs.rmSync.mock.calls).toEqual([["p", given]]);
});
