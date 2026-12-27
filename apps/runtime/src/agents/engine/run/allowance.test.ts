// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import path from "node:path";
import { describe, expect, it } from "vitest";
import { allowanceOf, standingFor } from "./allowance.js";

const CWD = path.resolve("/work/shop");
const run = (command: unknown, more: Record<string, unknown> = {}) => ({
	kind: "execute",
	title: "Bash",
	rawInput: { command, ...more },
});
/** Whether a yes to `given` answers `later`. */
const covers = (
	given: ReturnType<typeof run>,
	later: ReturnType<typeof run>,
) => {
	const own = allowanceOf(given, CWD);
	if (!own) throw new Error("the first call has no allowance");
	const standing = { ...own, id: "a1" };
	return standingFor(later, CWD, [standing]) === standing;
};

describe("a standing yes to one command", () => {
	it.each([
		["the same command", run("pnpm test cart"), run("pnpm test cart")],
		["the same argv", run(["git", "push"]), run(["git", "push"])],
		[
			"the same command told and timed another way",
			run("git push", { description: "Push it", timeout: 5 }),
			run("git push", { description: "Send the branch", run_in_background: true }),
		],
		[
			"the same folder named in full",
			run("pnpm test", { workdir: "packages/api" }),
			run("pnpm test", { cwd: path.join(CWD, "packages", "api") }),
		],
	])("answers %s", (_case, given, later) => {
		expect(covers(given, later)).toBe(true);
	});

	it.each([
		["another argument", run("pnpm test cart"), run("pnpm test checkout")],
		["one argument more", run("pnpm test"), run("pnpm test --run")],
		["a second command joined on", run("pnpm test"), run("pnpm test && git push")],
		["a second line", run("pnpm test"), run("pnpm test\ngit push")],
		["words split another way", run(["git", "commit", "-m", "a b"]), run(["git", "commit", "-m", "a", "b"])],
		["another shell", run(["bash", "-lc", "ls"]), run(["pwsh", "-Command", "ls"])],
		["another folder", run("pnpm test"), run("pnpm test", { workdir: "packages/api" })],
		["a folder outside the project", run("pnpm test"), run("pnpm test", { workdir: ".." })],
		["the command outside its sandbox", run("pnpm test"), run("pnpm test", { dangerouslyDisableSandbox: true })],
		["a tool that takes the same words", run("ls"), { ...run("ls"), kind: "other" }],
	])("does not answer %s", (_case, given, later) => {
		expect(covers(given, later)).toBe(false);
	});

	it("holds in the project's other worktrees, and not in another checkout's outside folder", () => {
		const other = path.resolve("/work/shop-2");
		const at = (cwd: string, workdir: string) =>
			allowanceOf(run("pnpm test", { workdir: path.resolve(cwd, workdir) }), cwd)?.rule;
		expect(at(other, "packages/api")).toBe(at(CWD, "packages/api"));
		expect(at(other, "../x/y")).toBe(at(CWD, "../x/y"));
		expect(at(path.resolve("/else/shop"), "../x")).not.toBe(at(CWD, "../x"));
	});
});

describe("what a person reads of it", () => {
	it.each([
		["a line", "  git status ", "git status"],
		["an argv", ["git", "status"], "git status"],
		["a line in the shell an agent wraps it in", ["/bin/bash", "-lc", "git status"], "git status"],
		["a long line", "x".repeat(300), `${"x".repeat(199)}…`],
	])("is the command, for %s", (_case, command, label) => {
		expect(allowanceOf(run(command), CWD)?.label).toBe(label);
	});
});

describe("a call no standing yes can cover", () => {
	it.each([
		["a command it does not name", { kind: "execute", title: "rm -rf build" }],
		["an empty command", run("  ")],
		["an edit", { kind: "edit", rawInput: { file_path: "src/cart.ts" } }],
		["a page", { kind: "fetch", rawInput: { url: "https://docs.example.com" } }],
		["an MCP tool", { kind: "other", title: "mcp__docs__search", rawInput: { q: "x" } }],
		["an MCP tool that takes a command", { kind: "other", title: "mcp__box__run", rawInput: { command: "ls" } }],
		["a mode switch", { kind: "switch_mode", title: "plan" }],
		["no call", undefined],
	])("is %s", (_case, call) => {
		expect(allowanceOf(call, CWD)).toBeNull();
	});
});
