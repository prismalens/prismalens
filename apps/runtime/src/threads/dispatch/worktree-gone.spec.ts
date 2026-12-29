// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Telling a deleted worktree location from one on a drive that is not plugged in. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (orig) => {
	const os = await orig<typeof import("node:os")>();
	return { ...os, homedir: () => home.dir || os.homedir() };
});
const reported = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("../../agents/harness/run-worktree.js", async (orig) => ({
	...(await orig<typeof import("../../agents/harness/run-worktree.js")>()),
	removalsReported: reported,
}));
const { missingWorktrees, worktreeState } = await import("./worktree-gone.js");
const { defaultWorktreeRoot } = await import("../../agents/harness/run-worktree.js");

const top = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-gone-")));
home.dir = top;
afterAll(() => rmSync(top, { recursive: true, force: true }));

/** Where a drive that is not plugged in would be. */
const unplugged = () => {
	if (process.platform !== "win32") return "/pl-no-such-drive/trees";
	const free = [..."QRSTUVWXYZ"].find((l) => !existsSync(`${l}:\\`));
	if (!free) throw new Error("every drive letter is in use");
	return `${free}:\\trees`;
};

describe("worktreeState", () => {
	it("a custom location deleted from a disk that answers is gone, not unreachable", async () => {
		const trees = join(top, "trees");
		mkdirSync(join(trees, "pl-1"), { recursive: true });
		expect(await worktreeState(join(trees, "pl-1"), [trees])).toBe("here");
		rmSync(trees, { recursive: true });
		expect(await worktreeState(join(trees, "pl-1"), [trees])).toBe("gone");
	});

	it("a custom location on a drive that is not there is unreachable", async () => {
		const trees = unplugged();
		expect(await worktreeState(join(trees, "pl-1"), [trees])).toBe("unreachable");
	});
});

describe("missingWorktrees, while PrismaLens is removing worktrees", () => {
	const dir = join(defaultWorktreeRoot(), "pl-no-such-run");
	const repo = { root: { memberId: "m", name: "a" }, dir };
	const ws = { layout: "single", repos: [repo] } as unknown as Parameters<typeof missingWorktrees>[0];

	it("a missing folder already recorded as removed is answered without waiting for the removals", async () => {
		reported.mockReset().mockReturnValue(new Promise(() => {}));
		expect(await missingWorktrees(ws, async () => [])).toEqual({ gone: [], unreachable: [] });
		expect(reported).not.toHaveBeenCalled();
	});

	it("a missing folder still listed as kept waits, and is not gone once its removal is recorded", async () => {
		let kept = [dir];
		reported.mockReset().mockImplementation(async () => {
			kept = [];
		});
		expect(await missingWorktrees(ws, async () => kept)).toEqual({ gone: [], unreachable: [] });
		expect(reported).toHaveBeenCalledTimes(1);
	});

	it("a missing folder still listed as kept after the removals was deleted outside PrismaLens", async () => {
		reported.mockReset().mockResolvedValue(undefined);
		expect(await missingWorktrees(ws, async () => [dir])).toEqual({ gone: [repo], unreachable: [] });
	});
});
