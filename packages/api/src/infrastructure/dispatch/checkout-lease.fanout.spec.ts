// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A worktree listing shares the capped folder reads (#1020): it holds few, so other checks get through. */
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

const { checkoutWorktrees, setCheckoutGit } = await import("./checkout-lease.js");
const { folderBusy, pendingCanonical } = await import("./folder-lock.js");

const TREES = Array.from({ length: 12 }, (_, i) => ({ path: `/code/shop-${i}`, branch: `wt/${i}` }));
const porcelain = TREES.map((t) => `worktree ${t.path}\0branch refs/heads/${t.branch}\0\0`).join("");

/** Every realpath is held until the test answers it; `peak` is the most pending at once. */
function hold() {
	const seen = { peak: 0 };
	setCheckoutGit(async () => ({ stdout: porcelain, stderr: "" }));
	fsMock.realpath.mockImplementation(
		(p: string) =>
			new Promise((r) => {
				seen.peak = Math.max(seen.peak, pendingCanonical());
				fsMock.ends.push(() => r(p));
			}),
	);
	return seen;
}

/** The value, or the error's message, so a refusal shows in the assertion. */
const outcome = <T>(read: Promise<T>) => read.catch((e: Error) => e.message);

/** Answers the newest held realpath first, until none is left. */
const drain = async () => {
	await vi.advanceTimersByTimeAsync(0);
	while (fsMock.ends.length) {
		fsMock.ends.pop()?.();
		await vi.advanceTimersByTimeAsync(0);
	}
};

afterEach(async () => {
	await vi.waitFor(() => {
		for (const end of fsMock.ends.splice(0)) end();
		expect(pendingCanonical()).toBe(0);
	});
	fsMock.realpath.mockReset();
	setCheckoutGit(null);
});

describe("checkoutWorktrees reads a few folders at a time", () => {
	it("lists 12 trees in git's order with at most 4 realpaths pending", async () => {
		const seen = hold();
		const listing = outcome(checkoutWorktrees("/code/shop"));
		await drain();
		expect(await listing).toEqual(TREES);
		expect(seen.peak).toBe(4);
	});

	it("leaves a folder check room while two listings of 12 hold 8 reads, and completes both", async () => {
		hold();
		const one = outcome(checkoutWorktrees("/code/shop"));
		const two = outcome(checkoutWorktrees("/code/shop"));
		// Each listing reads its own folder first; answering those starts the trees.
		await vi.advanceTimersByTimeAsync(0);
		for (const end of fsMock.ends.splice(0)) end();
		await vi.advanceTimersByTimeAsync(0);
		expect(pendingCanonical()).toBe(8);

		const db = {
			repository: { findUnique: async () => ({ plain: true, url: resolve("/code/notes") }) },
			investigation: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
		};
		const busy = outcome(folderBusy(db as never, "repo-1"));
		await drain();
		expect(await Promise.all([busy, one, two])).toEqual([false, TREES, TREES]);
	});
});
