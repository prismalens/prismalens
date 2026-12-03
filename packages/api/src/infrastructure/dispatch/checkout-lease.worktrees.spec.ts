// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The worktrees git lists for a borrowed checkout (#1024): parsed, and the one `worktree` call that may run. */
import { afterEach, describe, expect, it } from "vitest";
import {
	checkoutGit,
	checkoutWorktrees,
	parseWorktrees,
	setCheckoutGit,
	unquoteC,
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

/** `git worktree list --porcelain -z`: NUL ends each field, and a second NUL ends each record. */
const nul = (...trees: string[][]) =>
	trees.map((t) => `${t.join("\0")}\0`).join("\0");

describe("parseWorktrees on -z output", () => {
	it("reads NUL-ended fields and double-NUL-ended records like the newline form", () => {
		expect(parseWorktrees(nul(MAIN, FIX, SPIKE))).toEqual(
			parseWorktrees(porcelain(MAIN, FIX, SPIKE)),
		);
		expect(parseWorktrees(nul(MAIN, FIX, SPIKE))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
			{ path: "C:/work/shop-spike", branch: null },
		]);
	});

	it("keeps a path that holds a newline whole, and the branch after it", () => {
		const odd = ["worktree /home/me/line\nbreak", "HEAD eeee", "branch refs/heads/odd"];
		expect(parseWorktrees(nul(["worktree /home/me/shop", "HEAD aaaa"], odd))).toEqual([
			{ path: "/home/me/shop", branch: null },
			{ path: "/home/me/line\nbreak", branch: "odd" },
		]);
	});

	it("drops a bare and a prunable record in -z output too", () => {
		expect(parseWorktrees(nul(MAIN, BARE, GONE, FIX))).toEqual([
			{ path: "C:/work/shop", branch: "main" },
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
	});
});

describe("checkoutWorktrees asks git for -z", () => {
	afterEach(() => setCheckoutGit(null));
	const calls: string[][] = [];
	const FOLDER = "C:/work/shop";

	it("asks worktree list --porcelain -z first, and reads its NUL output", async () => {
		calls.length = 0;
		setCheckoutGit(async (args) => {
			calls.push(args);
			return { stdout: nul(MAIN, FIX), stderr: "" };
		});
		expect(await checkoutWorktrees(FOLDER)).toEqual([
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
		expect(calls).toEqual([
			["-c", "core.fsmonitor=", "worktree", "list", "--porcelain", "-z"],
		]);
	});

	it("falls back to the same command without -z when git rejects it, and reads the newline output", async () => {
		calls.length = 0;
		setCheckoutGit(async (args) => {
			calls.push(args);
			if (args.includes("-z")) throw new Error("unknown switch `z'");
			return { stdout: porcelain(MAIN, FIX), stderr: "" };
		});
		expect(await checkoutWorktrees(FOLDER)).toEqual([
			{ path: "C:/work/shop-fix", branch: "fix/cart" },
		]);
		expect(calls).toEqual([
			["-c", "core.fsmonitor=", "worktree", "list", "--porcelain", "-z"],
			["-c", "core.fsmonitor=", "worktree", "list", "--porcelain"],
		]);
	});

	it("rejects when both asks fail, so the caller flags the list unread", async () => {
		setCheckoutGit(async () => {
			throw new Error("git timed out");
		});
		await expect(checkoutWorktrees(FOLDER)).rejects.toThrow("git timed out");
	});
});

describe("parseWorktrees on newline output that git C-quotes", () => {
	it("unquotes a path whose newline git wrote as \\n, and keeps its branch", () => {
		const out = [
			"worktree /code/shop",
			"HEAD aaaa",
			"branch refs/heads/main",
			"",
			String.raw`worktree "/code/shop\nfix"`,
			"HEAD bbbb",
			"branch refs/heads/fix/cart",
			"",
		].join("\n");
		expect(parseWorktrees(out)).toEqual([
			{ path: "/code/shop", branch: "main" },
			{ path: "/code/shop\nfix", branch: "fix/cart" },
		]);
	});

	it("leaves an unquoted path alone, spaces included", () => {
		const out = ["worktree /code/my shop", "HEAD aaaa", "branch refs/heads/main", ""].join(
			"\n",
		);
		expect(parseWorktrees(out)).toEqual([{ path: "/code/my shop", branch: "main" }]);
	});

	it("never unquotes -z output: a path that merely starts and ends with a quote stays as written", () => {
		const odd = String.raw`worktree "/code/quoted\nname"`;
		expect(parseWorktrees(nul(["worktree /code/shop", "HEAD aaaa"], [odd, "HEAD bbbb"]))).toEqual([
			{ path: "/code/shop", branch: null },
			{ path: String.raw`"/code/quoted\nname"`, branch: null },
		]);
	});
});

describe("unquoteC", () => {
	it.each([
		["a newline", String.raw`"a\nb"`, "a\nb"],
		["a tab", String.raw`"tab\there"`, "tab\there"],
		["an escaped quote", String.raw`"q\"uote"`, 'q"uote'],
		["an escaped backslash", String.raw`"back\\slash"`, "back\\slash"],
		["the other C escapes", String.raw`"\a\b\v\f\r"`, "\x07\b\v\f\r"],
		["octal UTF-8 bytes", String.raw`"caf\303\251"`, "café"],
		["a four-byte octal sequence", String.raw`"\360\237\230\200"`, "\u{1F600}"],
		["an emoji left raw inside the quotes", '"x\u{1F600}y"', "x\u{1F600}y"],
		["a path with no escape", '"/code/shop"', "/code/shop"],
	])("maps %s back to the raw path", (_, quoted, raw) => {
		expect(unquoteC(quoted)).toBe(raw);
	});

	it.each([
		["a path with no quotes", "/code/shop"],
		["a path with spaces", "/code/my shop"],
		["a lone quote", '"'],
		["only a leading quote", '"/code/shop'],
		["only a trailing quote", '/code/shop"'],
		["an empty string", ""],
	])("returns %s unchanged", (_, s) => {
		expect(unquoteC(s)).toBe(s);
	});
});
