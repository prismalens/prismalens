// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import {
	CHUNK_DEADLINE_MS,
	ChunkUnavailable,
	type ChunkEnv,
	chunkLoader,
	isChunkUnavailable,
} from "./chunk-load";

const FETCH_FAILED = () =>
	new TypeError(
		"Failed to fetch dynamically imported module: http://localhost:3001/assets/PopoverImpl-D_hu-yeB.js",
	);

/** A clock that moves only when the loader sleeps, and a session store kept in a map. */
function env(reachable: boolean[]): ChunkEnv & {
	reloads: number;
	slept: number[];
	stored: Map<string, string>;
} {
	let now = 1_000_000;
	const stored = new Map<string, string>();
	const e = {
		reloads: 0,
		slept: [] as number[],
		stored,
		// Each probe takes the next answer; the last one holds from then on.
		reachable: async () =>
			(reachable.length > 1 ? reachable.shift() : reachable[0]) ?? true,
		reload: () => {
			e.reloads++;
		},
		sleep: async (ms: number) => {
			e.slept.push(ms);
			now += ms;
		},
		now: () => now,
		storage: {
			getItem: (k: string) => stored.get(k) ?? null,
			setItem: (k: string, v: string) => void stored.set(k, v),
		},
	};
	return e;
}

describe("chunkLoader (#1334 L3)", () => {
	it("keeps trying while the server is unreachable and loads the chunk once it answers, with no reload", async () => {
		const e = env([false, false, true]);
		const attempt = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(FETCH_FAILED())
			.mockRejectedValueOnce(FETCH_FAILED())
			.mockResolvedValueOnce("PopoverImpl");

		await expect(chunkLoader(e)(attempt)).resolves.toBe("PopoverImpl");
		expect(attempt).toHaveBeenCalledTimes(3);
		expect(e.slept).toEqual([500, 1_000]);
		expect(e.reloads).toBe(0);
	});

	it("reloads exactly once when the server answers but the chunk is gone (a new build), and shows Reload after that", async () => {
		const e = env([true]);
		const gone = vi
			.fn<() => Promise<string>>()
			.mockRejectedValue(FETCH_FAILED());

		const first = chunkLoader(e)(gone);
		await vi.waitFor(() => expect(e.reloads).toBe(1));
		// The page is going away: the load never settles into the boundary.
		expect(await Promise.race([first, Promise.resolve("pending")])).toBe(
			"pending",
		);
		// The answer is retried once before it counts as a new build.
		expect(gone).toHaveBeenCalledTimes(2);

		// After that reload, the same chunk still 404s: no second reload.
		const again = await chunkLoader(e)(gone).catch((err: unknown) => err);
		expect(e.reloads).toBe(1);
		expect(isChunkUnavailable(again)).toBe(true);
		expect((again as Error).message).toBe(
			"PrismaLens restarted with a new version and this part could not load.",
		);
	});

	it("gives up past the deadline while the server stays unreachable", async () => {
		const e = env([false]);
		const err = await chunkLoader(e)(() => Promise.reject(FETCH_FAILED())).catch(
			(x: unknown) => x,
		);

		expect(err).toBeInstanceOf(ChunkUnavailable);
		expect((err as Error).message).toBe(
			"PrismaLens could not be reached to load this part of the page.",
		);
		expect(e.slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(
			CHUNK_DEADLINE_MS,
		);
		expect(Math.max(...e.slept)).toBe(5_000);
		expect(e.reloads).toBe(0);
	});

	it("passes a module's own error straight through: only a failed fetch is a restart", async () => {
		const e = env([true]);
		const bug = new ReferenceError("x is not defined");
		const attempt = vi.fn<() => Promise<string>>().mockRejectedValue(bug);

		await expect(chunkLoader(e)(attempt)).rejects.toBe(bug);
		expect(attempt).toHaveBeenCalledTimes(1);
		expect(e.reloads).toBe(0);
	});

	it("never reloads without somewhere to record it, so a reload cannot loop", async () => {
		const e = { ...env([true]), storage: null };
		const err = await chunkLoader(e)(() => Promise.reject(FETCH_FAILED())).catch(
			(x: unknown) => x,
		);

		expect(isChunkUnavailable(err)).toBe(true);
	});
});
