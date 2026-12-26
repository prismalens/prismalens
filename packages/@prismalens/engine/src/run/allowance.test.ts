// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	allowanceOf,
	commandLineOf,
	folderOfCall,
	plainSteps,
	saidSteps,
	saidOfCall,
	standingFor,
} from "./allowance.js";

const CWD = path.resolve("/work/shop");
const run = (command: unknown, more: Record<string, unknown> = {}) => ({
	kind: "execute",
	title: "Bash",
	rawInput: { command, ...more },
});
const covers = (command: unknown, more?: Record<string, unknown>) => {
	const a = allowanceOf(run(command, more), CWD);
	return a && `${a.kind}: ${a.kind === "exact" ? a.label : a.rule}`;
};

describe("allowanceOf, a command", () => {
	it.each([
		["pnpm test", "command: pnpm test"],
		["pnpm test src/cart.test.ts --run", "command: pnpm test"],
		["npm run lint -- --fix", "command: npm run lint"],
		["git diff --stat HEAD~1", "command: git diff"],
		["gh pr view 12 --json title", "command: gh pr view"],
		["make check", "command: make check"],
		["npx vitest run", "command: npx vitest"],
		["cat src/cart.ts", "command: cat"],
		[`cat ${path.join(CWD, "src/cart.ts")}`, "command: cat"],
		[["bash", "-lc", "pnpm test"], "command: pnpm test"],
	])("%j is covered with others that start so", (command, want) => {
		expect(covers(command)?.startsWith(want)).toBe(true);
	});

	it.each([
		"git push",
		"git commit -m done",
		"git branch -D main",
		"gh pr merge 12 --squash",
		"rm -rf build",
		"node scripts/seed.mjs",
		"npx some-package",
		"curl https://example.com",
		"pnpm test && rm -rf build",
		"pnpm test; rm -rf build",
		"pnpm test | tee log",
		"pnpm test > log",
		"pnpm test $(rm -rf build)",
		"pnpm test\nrm -rf build",
		"cat .env",
		"cat ../other/notes.md",
		"cat ..\\other\\notes.md",
		"cat ~/.ssh/config",
		"git diff --output=../x",
	])("%j is kept as this exact command alone", (command) => {
		expect(allowanceOf(run(command), CWD)).toEqual({
			kind: "exact",
			rule: expect.stringMatching(/^[0-9a-f]{64}$/),
			label: command,
		});
	});

	it("reads a call that asks for more than the command, or runs outside the folder, as exact", () => {
		expect(covers("pnpm test", { dangerouslyDisableSandbox: true })).toBe("exact: pnpm test");
		expect(covers("pnpm test", { workdir: ".." })).toBe("exact: pnpm test");
		expect(covers("pnpm test", { workdir: "packages/api" })).toBe("command: pnpm test");
	});

	it("names the same exact command whatever the agent says of it, and another when its folder or input differs", () => {
		const rule = (more: Record<string, unknown>) => allowanceOf(run("git push", more), CWD)?.rule;
		expect(rule({ description: "Push it", timeout: 5 })).toBe(rule({ description: "Send the branch" }));
		expect(rule({ workdir: "packages/api" })).not.toBe(rule({}));
		expect(rule({ dangerouslyDisableSandbox: true })).not.toBe(rule({}));
	});

	it("covers nothing for a call that names no command", () => {
		expect(allowanceOf({ kind: "execute", title: "rm -rf build" }, CWD)).toBeNull();
	});
});

describe("allowanceOf, other calls", () => {
	it.each([
		["an edit, by its file in the project", { kind: "edit", rawInput: { filePath: path.join(CWD, "src/cart.ts") } }, { kind: "file", rule: "src/cart.ts", label: "src/cart.ts" }],
		["a page, by its site", { kind: "fetch", rawInput: { url: "https://docs.example.com/a?b=1" } }, { kind: "site", rule: "docs.example.com", label: "docs.example.com" }],
		["an MCP tool, by its name", { kind: "other", title: "mcp__docs__search_pages", rawInput: { q: "x" } }, { kind: "tool", rule: "mcp__docs__search_pages", label: "search_pages" }],
	])("covers %s", (_case, call, want) => {
		expect(allowanceOf(call, CWD)).toEqual(want);
	});

	it.each([
		["an edit outside the folder", { kind: "edit", rawInput: { file_path: path.resolve("/etc/hosts") } }],
		["an edit of a file that holds keys", { kind: "edit", rawInput: { file_path: ".env" } }],
		["an edit inside .git", { kind: "edit", rawInput: { file_path: ".git/config" } }],
		["an edit of two files", { kind: "edit", locations: [{ path: "a.ts" }, { path: "b.ts" }] }],
		["a delete", { kind: "delete", rawInput: { path: "a.ts" } }],
		["a mode switch", { kind: "switch_mode", title: "plan" }],
		["a title that is a sentence", { kind: "other", title: "Delete the database" }],
	])("covers nothing for %s", (_case, call) => {
		expect(allowanceOf(call, CWD)).toBeNull();
	});
});

describe("standingFor", () => {
	it("names the allowance a call stands on, and none for any other call", () => {
		const own = { id: "a1", kind: "command", rule: "pnpm test" } as const;
		expect(standingFor(run("pnpm test src/a.test.ts"), CWD, [own])).toBe(own);
		expect(standingFor(run("pnpm test && git push"), CWD, [own])).toBe(
			undefined,
		);
		expect(standingFor(run("pnpm build"), CWD, [own])).toBe(undefined);
		expect(standingFor(run("pnpm test"), CWD, [])).toBe(undefined);
	});
});

describe("what an ask says of its call", () => {
	it("unwraps the shell an agent puts around a line", () => {
		expect(commandLineOf(run(["/bin/bash", "-lc", "git status"]))).toBe("git status");
		expect(commandLineOf(run(["git", "status"]))).toBe("git status");
		expect(commandLineOf(run("  git status "))).toBe("git status");
		expect(commandLineOf(run(""))).toBeNull();
	});

	it("names the folder the call asks for, else the session's", () => {
		expect(folderOfCall(run("ls", { workdir: "packages/api" }), CWD)).toBe(path.join(CWD, "packages", "api"));
		expect(folderOfCall(run("ls"), CWD)).toBe(CWD);
	});

	it("keeps the agent's description only when it says more than the command", () => {
		expect(saidOfCall(run("pnpm test", { description: "Check  the cart" }))).toBe("Check the cart");
		expect(saidOfCall(run("pnpm test", { description: "pnpm test" }))).toBeNull();
		expect(saidOfCall(run("pnpm test"))).toBeNull();
	});

	it("reads steps joined by && and nothing a shell expands", () => {
		expect(plainSteps('git add -A && git commit -m "Fix it"')).toEqual([
			["git", "add", "-A"],
			["git", "commit", "-m", "Fix it"],
		]);
		expect(plainSteps("git push || true")).toBeNull();
		expect(plainSteps("echo $HOME")).toBeNull();
		expect(plainSteps("git add -A &&")).toBeNull();
	});

	const MESSAGE = 'Fix it; <a@b.c> & "more"\n\nIt\'s done';
	it.each([
		["a message of many lines", `git add -A && git commit -m "One\n\nBy <a@b.c> & co"`, "One\n\nBy <a@b.c> & co"],
		["a here-document", `git add -A && git commit -m "$(cat <<'EOF'\n${MESSAGE}\nEOF\n)"`, MESSAGE],
		["single quotes over many lines", "git add -A && git commit -m 'One\n\nBy a & co; $x'", "One\n\nBy a & co; $x"],
		["a PowerShell here-string", `git add -A && git commit -m @'\n${MESSAGE}\n'@`, MESSAGE],
	])("saidSteps keeps %s as one word", (_case, line, message) => {
		expect(saidSteps(line)).toEqual([
			["git", "add", "-A"],
			["git", "commit", "-m", message],
		]);
		expect(plainSteps(line)).toBeNull();
	});

	it.each([
		["errors sent with the output", "git push 2>&1"],
		["errors thrown away", "git push 2>/dev/null"],
		["PowerShell's nothing", "git push 2>$null"],
		["only the last lines shown", "git push 2>&1 | tail -n 5"],
		["PowerShell's text", "git push | Out-String"],
		["settings that change no act", "GH_PAGER=cat GIT_TERMINAL_PROMPT=0 git push"],
		["the program's file ending", "git.exe push"],
	])("saidSteps reads a step past %s", (_case, line) => {
		expect(saidSteps(line)).toEqual([["git", "push"]]);
	});

	it.each([
		["a setting that moves the act", "GIT_DIR=/other git push", [["GIT_DIR=/other", "git", "push"]]],
		["a message that ends like a pipe", 'git commit -m "x | tail -5"', [["git", "commit", "-m", "x | tail -5"]]],
	])("saidSteps keeps %s", (_case, line, steps) => {
		expect(saidSteps(line)).toEqual(steps);
	});

	it.each([
		["a second line outside quotes", 'git commit -m "One"\nrm -rf .'],
		["what a shell expands in quotes", 'git commit -m "$(rm -rf .)"'],
		["a here-document a shell expands", 'git commit -m "$(cat <<EOF\n$(rm -rf .)\nEOF\n)"'],
		["marks in single quotes, which cmd.exe acts on", "git commit -m 'a & b'"],
		["a pipe", 'git commit -m "One" | tee log'],
		["output written to a file", "git push > log.txt"],
		["a pipe that shows a file", "git push | cat other.txt"],
	])("saidSteps reads nothing past %s", (_case, line) => {
		expect(saidSteps(line)).toBeNull();
	});
});
