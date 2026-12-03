// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The worktrees git lists for a borrowed checkout (#1024): parsed, and the one `worktree` call that may run. */
import { afterEach, describe, expect, it } from "vitest";
import {
	checkoutGit,
	checkoutWorktrees,
	parseWorktrees,
	setCheckoutGit,
} from "./checkout-lease.js";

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
/** `git worktree list --porcelain -z`: NUL ends each field, and a second NUL ends each record. */
const nul = (...trees: string[][]) =>
	trees.map((t) => `${t.join("\0")}\0`).join("\0");
/** What a git older than 2.36 prints without -z: newline-ended, a raw newline in a path unquoted. */
const porcelain = (...trees: string[][]) =>
	`${trees.map((t) => t.join("\n")).join("\n\n")}\n`;

describe("parseWorktrees reads -z output", () => {
	it("keeps the main tree first and returns each tree's path and branch, in git's order", () => {
		expect(parseWorktrees(nul(MAIN, FIX, SPIKE))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
			{ path: "C:/work/shop-spike", branch: null },
		]);
	});

	it("returns the main tree alone for a checkout with no other tree, and nothing for no output", () => {
		expect(parseWorktrees(nul(MAIN))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
		]);
		expect(parseWorktrees("")).toEqual([]);
	});

	it("gives branch null for a detached tree and strips only the leading refs/heads/", () => {
		const nested = ["worktree C:/work/n", "HEAD eeee", "branch refs/heads/a/refs/heads/b"];
		expect(parseWorktrees(nul(MAIN, SPIKE, nested))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-spike", branch: null },
			{ path: "C:/work/n", branch: "a/refs/heads/b" },
		]);
	});

	it("drops a bare entry and a prunable one", () => {
		expect(parseWorktrees(nul(MAIN, BARE, GONE, FIX))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
	});

	it("drops a bare first entry too, and keeps the trees linked to it", () => {
		expect(parseWorktrees(nul(BARE, FIX))).toEqual([
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
	});

	it("keeps a path with spaces whole", () => {
		const spaced = ["worktree /home/me/my shop/fix", "HEAD ffff", "branch refs/heads/x"];
		expect(parseWorktrees(nul(["worktree /home/me/shop", "HEAD aaaa"], spaced))).toEqual([
			{ path: "/home/me/shop", branch: null },
			{ path: "/home/me/my shop/fix", branch: "x" },
		]);
	});

	it("keeps a path that holds a newline whole, and the branch after it", () => {
		const odd = ["worktree /home/me/line\nbreak", "HEAD eeee", "branch refs/heads/odd"];
		expect(parseWorktrees(nul(["worktree /home/me/shop", "HEAD aaaa"], odd))).toEqual([
			{ path: "/home/me/shop", branch: null },
			{ path: "/home/me/line\nbreak", branch: "odd" },
		]);
	});

	it("leaves a path that merely starts and ends with a quote as written", () => {
		const quoted = [String.raw`worktree "/code/quoted\nname"`, "HEAD bbbb"];
		expect(parseWorktrees(nul(["worktree /code/shop", "HEAD aaaa"], quoted))).toEqual([
			{ path: "/code/shop", branch: null },
			{ path: String.raw`"/code/quoted\nname"`, branch: null },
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

describe("checkoutWorktrees lists only with -z", () => {
	afterEach(() => setCheckoutGit(null));
	const calls: string[][] = [];
	const ASK = ["-c", "core.fsmonitor=", "worktree", "list", "--porcelain", "-z"];
	// Not one of the listed paths, so the folder's own exclusion never hides an entry.
	const FOLDER = "/code/other";

	it("asks worktree list --porcelain -z, once, and reads its NUL output", async () => {
		calls.length = 0;
		setCheckoutGit(async (args) => {
			calls.push(args);
			return { stdout: nul(MAIN, FIX), stderr: "" };
		});
		expect(await checkoutWorktrees(FOLDER)).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
		expect(calls).toEqual([ASK]);
	});

	it("leaves out the tree that is the folder itself", async () => {
		setCheckoutGit(async () => ({ stdout: nul(MAIN, FIX), stderr: "" }));
		expect(await checkoutWorktrees("C:/work/shop")).toEqual([
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
	});

	it("rejects when git refuses -z, as a git older than 2.36 does, and never asks again without it", async () => {
		calls.length = 0;
		setCheckoutGit(async (args) => {
			calls.push(args);
			if (args.includes("-z")) throw new Error("error: unknown switch `z'");
			// What a plain call would print: a raw newline splits the path.
			return {
				stdout: porcelain(MAIN, [
					"worktree /code/shop\nfix",
					"HEAD bbbb",
					"branch refs/heads/fix",
				]),
				stderr: "",
			};
		});
		await expect(checkoutWorktrees(FOLDER)).rejects.toThrow("unknown switch");
		expect(calls).toEqual([ASK]);
	});

	it("rejects, with git's message, when git fails for any other reason", async () => {
		setCheckoutGit(async () => {
			throw new Error("git timed out");
		});
		await expect(checkoutWorktrees(FOLDER)).rejects.toThrow("git timed out");
	});
});
