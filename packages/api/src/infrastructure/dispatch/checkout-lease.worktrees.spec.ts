// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The worktrees git lists for a borrowed checkout (#1024): parsed, and the one `worktree` call that may run. */
import { afterEach, describe, expect, it } from "vitest";
import { checkoutGit, parseWorktrees, setCheckoutGit } from "./checkout-lease.js";

const MAIN = ["worktree C:/work/shop", "HEAD aaaa", "branch refs/heads/main"];
const FIX = ["worktree C:/work/shop-fix", "HEAD bbbb", "branch refs/heads/fix/cart"];
const SPIKE = ["worktree C:/work/shop-spike", "HEAD cccc", "detached"];
const BARE = ["worktree C:/work/shop-bare", "bare"];
const GONE = [
	"worktree C:/work/shop-gone",
	"HEAD dddd",
	"branch refs/heads/old",
	"prunable gitdir file points to non-existent location",
];
const porcelain = (...trees: string[][]) =>
	`${trees.map((t) => t.join("\n")).join("\n\n")}\n`;

describe("parseWorktrees", () => {
	it("keeps the main tree first and returns each tree's path and branch, in git's order", () => {
		expect(parseWorktrees(porcelain(MAIN, FIX, SPIKE))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
			{ path: "C:/work/shop-spike", branch: null },
		]);
	});

	it("returns the main tree alone for a checkout with no other tree, and nothing for no output", () => {
		expect(parseWorktrees(porcelain(MAIN))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
		]);
		expect(parseWorktrees("")).toEqual([]);
	});

	it("gives branch null for a detached tree and strips only the leading refs/heads/", () => {
		const nested = ["worktree C:/work/n", "HEAD eeee", "branch refs/heads/a/refs/heads/b"];
		expect(parseWorktrees(porcelain(MAIN, SPIKE, nested))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-spike", branch: null },
			{ path: "C:/work/n", branch: "a/refs/heads/b" },
		]);
	});

	it("drops a bare entry and a prunable one", () => {
		expect(parseWorktrees(porcelain(MAIN, BARE, GONE, FIX))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
	});

	it("drops a bare first entry too, and keeps the trees linked to it", () => {
		expect(parseWorktrees(porcelain(BARE, FIX))).toEqual([
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
	});

	it("reads CRLF output the same as LF output", () => {
		const crlf = porcelain(MAIN, FIX, SPIKE).replaceAll("\n", "\r\n");
		expect(parseWorktrees(crlf)).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
			{ path: "C:/work/shop-spike", branch: null },
		]);
	});

	it("keeps a path with spaces whole", () => {
		const spaced = ["worktree /home/me/my shop/fix", "HEAD ffff", "branch refs/heads/x"];
		expect(parseWorktrees(porcelain(["worktree /home/me/shop", "HEAD aaaa"], spaced))).toEqual([
			{ path: "/home/me/shop", branch: null },
			{ path: "/home/me/my shop/fix", branch: "x" },
		]);
	});
});

describe("git on a borrowed checkout lists worktrees and writes none", () => {
	afterEach(() => setCheckoutGit(null));

	it("runs worktree list with its own arguments, behind the fsmonitor guard", async () => {
		const seen: string[][] = [];
		setCheckoutGit(async (args) => {
			seen.push(args);
			return { stdout: "listed", stderr: "" };
		});
		const out = await checkoutGit(["worktree", "list", "--porcelain"], "/code/shop");
		expect(out.stdout).toBe("listed");
		expect(seen).toEqual([["-c", "core.fsmonitor=", "worktree", "list", "--porcelain"]]);
	});

	it.each([
		["add", ["worktree", "add", "../x"]],
		["remove", ["worktree", "remove", "../x"]],
		["prune", ["worktree", "prune"]],
		["move", ["worktree", "move", "a", "b"]],
		["lock", ["worktree", "lock", "../x"]],
		["repair", ["worktree", "repair"]],
		["no subcommand", ["worktree"]],
		["a flag first", ["worktree", "--porcelain", "list"]],
	])("refuses worktree %s before git sees it", async (_, args) => {
		const seen: string[][] = [];
		setCheckoutGit(async (a) => {
			seen.push(a);
			return { stdout: "", stderr: "" };
		});
		await expect(checkoutGit(args, "/code/shop")).rejects.toThrow(
			"git worktree never runs on a borrowed checkout",
		);
		expect(seen).toEqual([]);
	});
});
