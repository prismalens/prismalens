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
const { worktreeState } = await import("./worktree-gone.js");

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
