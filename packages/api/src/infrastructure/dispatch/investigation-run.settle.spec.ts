// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pl-settle-")));
const { restore: restoreHome } = openTestHome(join(root, "data"));

vi.mock("./harness-receipt.js", async (orig) => ({
	...(await orig<typeof import("./harness-receipt.js")>()),
	recordLeftovers: vi.fn(async () => {}),
}));

const { runDirFor, settleRun } = await import("./investigation-run.js");
const { readReceipt, recordLeftovers, writeReceipt } = await import("./harness-receipt.js");

afterAll(() => {
	restoreHome();
	rmSync(root, { recursive: true, force: true });
});

describe("settleRun", () => {
	it("settles, releases the lease, and clears the receipt without waiting on a pending leftovers listing", async () => {
		const id = "33333333-3333-4333-8333-333333333333";
		const dir = runDirFor(id);
		mkdirSync(dir, { recursive: true });
		writeReceipt(dir, 4242);
		let finishListing!: () => void;
		vi.mocked(recordLeftovers).mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishListing = resolve;
				}),
		);
		const releaseLease = vi.fn(async () => {});
		try {
			let settled = false;
			const settling = settleRun({ releaseLease }, id, false).then(() => {
				settled = true;
			});
			await vi.advanceTimersByTimeAsync(100);
			expect(settled).toBe(true);
			await settling;
			expect(recordLeftovers).toHaveBeenCalledWith(dir);
			expect(releaseLease).toHaveBeenCalledTimes(1);
			expect(releaseLease).toHaveBeenCalledWith(id);
			expect(readReceipt(dir)).toBeNull();
		} finally {
			finishListing?.();
		}
	});
});
