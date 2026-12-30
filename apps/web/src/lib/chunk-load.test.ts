// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import {
	CHUNK_DEADLINE_MS,
	ChunkUnavailable,
	type Build,
	type ChunkEnv,
	buildOf,
	chunkLoader,
	isChunkUnavailable,
} from "./chunk-load";

const FETCH_FAILED = () =>
	new TypeError(
		"Failed to fetch dynamically imported module: http://localhost:3001/assets/PopoverImpl-D_hu-yeB.js",
	);

/** A clock that moves only when the loader sleeps, and a session store kept in a map. */
function env(builds: Build[]): ChunkEnv & {
	deadline: Promise<void>;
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
		build: async () =>
			(builds.length > 1 ? builds.shift() : builds[0]) ?? "same",
		reload: () => {
			e.reloads++;
		},
		sleep: async (ms: number) => {
			e.slept.push(ms);
			now += ms;
		},
		now: () => now,
		// The deadline timer fires only when a test says so.
		deadline: new Promise<void>(() => {}),
		after: () => e.deadline,
		storage: {
			getItem: (k: string) => stored.get(k) ?? null,
			setItem: (k: string, v: string) => void stored.set(k, v),
		},
	};
	return e;
}

describe("chunkLoader (#1334 L3)", () => {
	it("keeps trying while the server is unreachable and loads the chunk once it answers, with no reload", async () => {
		const e = env(["unreachable", "unreachable"]);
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

	it("reloads exactly once when PrismaLens answers with a new build, and shows Reload after that", async () => {
		const e = env(["new"]);
		const gone = vi
			.fn<() => Promise<string>>()
			.mockRejectedValue(FETCH_FAILED());

		const first = chunkLoader(e)(gone);
		await vi.waitFor(() => expect(e.reloads).toBe(1));
		// The page is going away: the load never settles into the boundary.
		expect(await Promise.race([first, Promise.resolve("pending")])).toBe(
			"pending",
		);
		expect(gone).toHaveBeenCalledTimes(1);

		// After that reload, the same chunk still 404s: no second reload.
		const again = await chunkLoader(e)(gone).catch((err: unknown) => err);
		expect(e.reloads).toBe(1);
		expect(isChunkUnavailable(again)).toBe(true);
		expect((again as Error).message).toBe(
			"PrismaLens was updated and this part of the page could not load.",
		);
	});

	it("gives up past the deadline while the server stays unreachable", async () => {
		const e = env(["unreachable"]);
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
		const e = env(["new"]);
		const bug = new ReferenceError("x is not defined");
		const attempt = vi.fn<() => Promise<string>>().mockRejectedValue(bug);

		await expect(chunkLoader(e)(attempt)).rejects.toBe(bug);
		expect(attempt).toHaveBeenCalledTimes(1);
		expect(e.reloads).toBe(0);
	});

	it("never reloads on the same build: a chunk that failed while PrismaLens answers is tried again, then offered as Reload", async () => {
		const e = env(["same"]);
		const attempt = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(FETCH_FAILED())
			.mockResolvedValueOnce("PopoverImpl");

		await expect(chunkLoader(e)(attempt)).resolves.toBe("PopoverImpl");
		expect(e.reloads).toBe(0);

		const err = await chunkLoader(env(["same"]))(() => Promise.reject(FETCH_FAILED())).catch((x: unknown) => x);
		expect(isChunkUnavailable(err)).toBe(true);
	});

	it("offers Reload within 20 s when PrismaLens answers but the file keeps failing", async () => {
		const e = env(["same"]);
		const err = await chunkLoader(e)(() => Promise.reject(FETCH_FAILED())).catch(
			(x: unknown) => x,
		);

		expect((err as Error).message).toBe(
			"PrismaLens answers, but this part of the page could not load.",
		);
		expect(e.slept).toEqual([500, 1_000, 2_000, 4_000, 5_000, 5_000]);
		expect(e.reloads).toBe(0);
	});

	it("counts a file's failures again after a restart: time spent unreachable is not held against it", async () => {
		const e = env([...Array(6).fill("unreachable"), "same"]);
		const attempt = vi.fn<() => Promise<string>>();
		for (let i = 0; i < 9; i++) attempt.mockRejectedValueOnce(FETCH_FAILED());
		attempt.mockResolvedValueOnce("PopoverImpl");

		await expect(chunkLoader(e)(attempt)).resolves.toBe("PopoverImpl");
		expect(attempt).toHaveBeenCalledTimes(10);
	});

	it("never reloads without somewhere to record it, so a reload cannot loop", async () => {
		const e = env(["new"]);
		// The copy shares e's reload, which counts on e.
		const err = await chunkLoader({ ...e, storage: null })(() => Promise.reject(FETCH_FAILED())).catch(
			(x: unknown) => x,
		);

		expect(isChunkUnavailable(err)).toBe(true);
		expect(e.reloads).toBe(0);
	});

	it("gives up past the deadline while an import hangs, never a load that stays pending", async () => {
		const e = env(["unreachable"]);
		let fire = () => {};
		e.deadline = new Promise<void>((r) => {
			fire = r;
		});
		const hung = chunkLoader(e)(() => new Promise<string>(() => {})).catch(
			(x: unknown) => x,
		);
		fire();

		const err = await hung;
		expect(isChunkUnavailable(err)).toBe(true);
		expect((err as Error).message).toBe(
			"PrismaLens could not be reached to load this part of the page.",
		);
		expect(e.reloads).toBe(0);
	});
});

it("the deadline also ends a wait on a build probe that hangs (#1334 L3)", async () => {
	const e = env(["unreachable"]);
	let fire = () => {};
	e.deadline = new Promise<void>((r) => {
		fire = r;
	});
	e.build = () => new Promise<Build>(() => {});
	const hung = chunkLoader(e)(() => Promise.reject(FETCH_FAILED())).catch(
		(x: unknown) => x,
	);
	fire();

	expect(isChunkUnavailable(await hung)).toBe(true);
});

describe("buildOf (#1334 L3)", () => {
	const ours = "/assets/index-BqX1.js";
	const shell = (entry: string) =>
		`<!doctype html><html><head><script>window.__plEarly={at:1,res:{}};</script><link rel="modulepreload" crossorigin href="${entry}"></head><body><div id="root"></div></body></html>`;

	it("reads this build, a new build, or a page that is not PrismaLens at all", () => {
		expect(buildOf(shell(ours), ours)).toBe("same");
		expect(buildOf(shell("/assets/index-Zz9Q.js"), ours)).toBe("new");
		expect(
			buildOf("<html><body><h1>Down for maintenance</h1></body></html>", ours),
		).toBe("unreachable");
		// A maintenance page built with Vite has an index entry of its own, but not PrismaLens's shell.
		expect(
			buildOf(
				'<html><head><script type="module" src="/assets/index-maintenance123.js"></script></head></html>',
				ours,
			),
		).toBe("unreachable");
		expect(buildOf(shell("/assets/index-Zz9Q.js"), null)).toBe("same");
	});
});
