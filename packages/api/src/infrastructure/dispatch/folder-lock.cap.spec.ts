// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsMock = vi.hoisted(() => ({
	ends: [] as Array<() => void>,
	realpath: vi.fn(),
}));
vi.mock("node:fs/promises", async (orig) => {
	const real = await orig<typeof import("node:fs/promises")>();
	return { ...real, realpath: fsMock.realpath };
});

const {
	CANONICAL_MAX,
	CANONICAL_WAIT_MS,
	CanonicalBusy,
	canonical,
	folderBusy,
	isCanonical,
	liveIn,
	pendingCanonical,
} = await import("./folder-lock.js");

/** A realpath on stalled storage: it never answers until the test lets it. */
function stall() {
	fsMock.realpath.mockImplementation(
		(p: string) =>
			new Promise((r) => {
				fsMock.ends.push(() => r(p));
			}),
	);
}

/** Lets the fake clock run `ms`, so a read that never answers gives up on its own deadline. */
const giveUp = async <T>(read: Promise<T>, ms: number) => {
	await vi.advanceTimersByTimeAsync(ms);
	return read;
};

const at = (...p: string[]) => resolve("/", "code", ...p);

/** Fills every place with a read that gave up on its answer but is still pending. */
const fill = async () => {
	stall();
	for (let i = 0; i < CANONICAL_MAX; i++) await giveUp(canonical(at(`f${i}`), 5), 5);
};

/** A read's outcome so far, its answer or its error; undefined while it has none. */
function watch(read: Promise<unknown>) {
	const seen: { outcome?: unknown } = {};
	const keep = (o: unknown) => {
		seen.outcome = o;
	};
	read.then(keep, keep);
	return seen;
}

/** Lets the oldest held realpath answer, and whatever that frees run. */
const answerOldest = async () => {
	fsMock.ends.shift()?.();
	await vi.advanceTimersByTimeAsync(0);
};

/** The paths realpath was asked for after the places filled. */
const startedLater = () => fsMock.realpath.mock.calls.slice(CANONICAL_MAX).map((c) => c[0]);

afterEach(async () => {
	// Again on each try: an answered read may hand its place to a waiter, which holds a new one.
	await vi.waitFor(() => {
		for (const end of fsMock.ends.splice(0)) end();
		expect(pendingCanonical()).toBe(0);
	});
	fsMock.realpath.mockReset();
});

describe("canonical paths on stalled storage are capped (#1020, CP3 r3 OBJ-010)", () => {
	it("counts each realpath until it settles, and past the cap starts none", async () => {
		stall();
		for (let i = 0; i < CANONICAL_MAX; i++)
			expect(await giveUp(canonical(at(`f${i}`), 5), 5)).toBeNull();
		expect(pendingCanonical()).toBe(CANONICAL_MAX);
		const refused = expect(canonical(at("one-more"), 5)).rejects.toThrow(new CanonicalBusy());
		await vi.advanceTimersByTimeAsync(CANONICAL_WAIT_MS);
		await refused;
		expect(fsMock.realpath).toHaveBeenCalledTimes(CANONICAL_MAX);
		// Unknown is never "canonical": a run or Start git here refuses.
		expect(await giveUp(isCanonical(at("again"), 5), CANONICAL_WAIT_MS)).toBe(false);
	});

	it("the run lock fails closed when it cannot read the folders", async () => {
		stall();
		for (let i = 0; i < CANONICAL_MAX; i++)
			await giveUp(canonical(at(`f${i}`), 5), 5);
		const db = {
			repository: { findUnique: vi.fn(async () => ({ plain: true, url: at("notes") })) },
			investigation: { findMany: vi.fn(async () => []) },
		};
		expect(await giveUp(folderBusy(db as never, "repo-1"), CANONICAL_WAIT_MS)).toBe(true);
	});

	it("bounds the fan-out over live runs: too many to check is busy, checked one at a time", async () => {
		fsMock.realpath.mockImplementation(async (p: string) => p);
		const many = Array.from({ length: 40 }, (_, i) => ({ repository: { url: at(`r${i}`) } }));
		const db = { investigation: { findMany: vi.fn(async () => many) } };
		expect(await liveIn(db as never, at("notes"))).toBe(true);
		const few = [{ repository: { url: at("other") } }];
		let peak = 0;
		fsMock.realpath.mockImplementation(async (p: string) => {
			peak = Math.max(peak, pendingCanonical());
			return p;
		});
		expect(await liveIn({ investigation: { findMany: vi.fn(async () => few) } } as never, at("notes"))).toBe(false);
		expect(peak).toBe(1);
	});
});

describe("a read past the cap waits for a place", () => {
	it("takes a place that frees before the wait ends, and then has its full ms", async () => {
		await fill();
		const late = watch(canonical(at("late"), 50));
		await vi.advanceTimersByTimeAsync(CANONICAL_WAIT_MS - 1);
		expect(startedLater()).toEqual([]);
		await answerOldest();
		expect(startedLater()).toEqual([at("late")]);
		await vi.advanceTimersByTimeAsync(49);
		expect(late.outcome).toBeUndefined();
		fsMock.ends.pop()?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(late.outcome).toBe(at("late"));
	});

	it("gives freed places to the waiting reads in the order they arrived", async () => {
		await fill();
		for (const name of ["first", "second", "third"]) watch(canonical(at(name), 5));
		await answerOldest();
		expect(startedLater()).toEqual([at("first")]);
		await answerOldest();
		expect(startedLater()).toEqual([at("first"), at("second")]);
		await answerOldest();
		expect(startedLater()).toEqual([at("first"), at("second"), at("third")]);
		expect(pendingCanonical()).toBe(CANONICAL_MAX);
	});

	it("rejects CanonicalBusy at CANONICAL_WAIT_MS and not before, starting no realpath", async () => {
		expect(CANONICAL_WAIT_MS).toBe(1000);
		await fill();
		const late = watch(canonical(at("late"), 5));
		await vi.advanceTimersByTimeAsync(CANONICAL_WAIT_MS - 1);
		expect(late.outcome).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(late.outcome).toEqual(new CanonicalBusy());
		expect(startedLater()).toEqual([]);
	});

	it("passes a waiter that gave up: the next place goes to one still waiting", async () => {
		await fill();
		const gone = watch(canonical(at("gone"), 5));
		await vi.advanceTimersByTimeAsync(CANONICAL_WAIT_MS / 2);
		watch(canonical(at("still-waiting"), 5));
		await vi.advanceTimersByTimeAsync(CANONICAL_WAIT_MS / 2);
		expect(gone.outcome).toEqual(new CanonicalBusy());
		await answerOldest();
		expect(startedLater()).toEqual([at("still-waiting")]);
		expect(pendingCanonical()).toBe(CANONICAL_MAX);
	});

	it("answers a burst of 20 reads with never more than CANONICAL_MAX pending", async () => {
		let peak = 0;
		fsMock.realpath.mockImplementation(
			(p: string) =>
				new Promise((r) => {
					peak = Math.max(peak, pendingCanonical());
					fsMock.ends.push(() => r(p));
				}),
		);
		const paths = Array.from({ length: 20 }, (_, i) => at(`b${i}`));
		const reads = watch(Promise.all(paths.map((p) => canonical(p))));
		while (fsMock.ends.length) await answerOldest();
		expect(reads.outcome).toEqual(paths);
		expect(peak).toBe(CANONICAL_MAX);
	});
});
