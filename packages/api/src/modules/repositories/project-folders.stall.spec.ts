// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A stalled drive: a `.git` read that never answers holds a slot until it settles. */
import { describe, expect, it, vi } from "vitest";

const stall = vi.hoisted(() => ({ release: [] as (() => void)[] }));
vi.mock("node:fs/promises", async (orig) => {
	const real = await orig<typeof import("node:fs/promises")>();
	return {
		...real,
		lstat: () =>
			new Promise((_, reject) => {
				stall.release.push(() =>
					reject(Object.assign(new Error("gone"), { code: "ENOENT" })),
				);
			}),
	};
});

const { gitFolder, outstandingGitReads } = await import("./project-folders.js");

describe("gitFolder on a stalled drive", () => {
	it("answers unknown past its time, starts at most two reads, and frees them when they settle", async () => {
		const pending = Promise.all(
			["/a", "/b", "/c", "/d"].map((p) => gitFolder(p, 20)),
		);
		await vi.advanceTimersByTimeAsync(20);
		const answers = await pending;
		expect(answers).toEqual([
			{ kind: "unknown" },
			{ kind: "unknown" },
			{ kind: "unknown" },
			{ kind: "unknown" },
		]);
		expect([outstandingGitReads(), stall.release.length]).toEqual([2, 2]);
		// A read's second step stalls too; release each as it starts.
		for (let i = 0; i < 4 && outstandingGitReads() > 0; i++) {
			for (const r of stall.release.splice(0)) r();
			await vi.advanceTimersByTimeAsync(0);
		}
		expect(outstandingGitReads()).toBe(0);
	});
});
