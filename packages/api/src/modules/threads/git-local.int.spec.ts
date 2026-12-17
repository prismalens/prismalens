// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitFiles, createBranch, gitPreview } from "./git-local.js";

vi.setConfig({ testTimeout: 15_000 });

let repo: string;

const git = (...args: string[]) =>
	execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const write = (name: string, body: string) => {
	mkdirSync(join(repo, name, ".."), { recursive: true });
	writeFileSync(join(repo, name), body);
};
const head = () => git("rev-parse", "HEAD");
const committed = (sha: string) => git("show", "--name-only", "--format=", sha).split("\n").filter(Boolean).sort();
const hook = (name: string, body: string) => {
	const path = join(repo, ".git", "hooks", name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
};

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "pl-git-local-"));
	execFileSync("git", ["init", "-b", "main", repo]);
	git("config", "user.name", "Test User");
	git("config", "user.email", "test@example.com");
	git("config", "core.autocrlf", "false");
	write("a.txt", "a0\n");
	write("b.txt", "b0\n");
	write("c.txt", "c0\n");
	git("add", ".");
	git("commit", "-m", "initial");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("gitPreview", () => {
	it("lists modified and untracked files, and names the branch", async () => {
		write("a.txt", "a1\n");
		write("new/d.txt", "d\n");
		const p = await gitPreview(repo);
		expect([...p.files].sort()).toEqual(["a.txt", "new/d.txt"]);
		expect(p.branch).toBe("main");
		expect(typeof p.message).toBe("string");
		expect(p.revision).toMatch(/\S/);
	});

	it("keeps the revision while nothing changes and moves it when a listed file's content changes", async () => {
		write("a.txt", "a1\n");
		const first = await gitPreview(repo);
		expect((await gitPreview(repo)).revision).toBe(first.revision);
		write("a.txt", "a2\n");
		expect((await gitPreview(repo)).revision).not.toBe(first.revision);
	});

	it("lists nothing on a clean tree", async () => {
		expect((await gitPreview(repo)).files).toEqual([]);
	});
});

describe("commitFiles", () => {
	it("commits only the selected files, tracked and untracked, and leaves the rest uncommitted", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		write("new.txt", "n\n");
		write("other-new.txt", "o\n");
		const p = await gitPreview(repo);
		const before = head();
		await commitFiles(repo, { files: ["a.txt", "new.txt"], revision: p.revision, message: "pick two" });
		expect(git("rev-parse", "HEAD~1")).toBe(before);
		expect(committed("HEAD")).toEqual(["a.txt", "new.txt"]);
		expect(git("log", "-1", "--format=%s")).toBe("pick two");
		expect(git("show", "HEAD:a.txt")).toBe("a1");
		const left = git("status", "--porcelain").split("\n").map((l) => l.trim()).sort();
		expect(left).toEqual(["?? other-new.txt", "M b.txt"]);
	});

	it("leaves an unrelated staged file staged and out of the commit", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		git("add", "b.txt");
		const p = await gitPreview(repo);
		await commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "only a" });
		expect(committed("HEAD")).toEqual(["a.txt"]);
		expect(git("diff", "--cached", "--name-only")).toBe("b.txt");
		expect(git("show", ":b.txt")).toBe("b1");
	});

	it("refuses a selected file whose content changed after the preview, and commits nothing", async () => {
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		write("a.txt", "a-edited-later\n");
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "stale" })).rejects.toThrow();
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("refuses when HEAD moved after the preview", async () => {
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		write("c.txt", "c1\n");
		git("commit", "-am", "someone else");
		const moved = head();
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "stale" })).rejects.toThrow();
		expect(head()).toBe(moved);
	});

	it("refuses a file that was not in the preview", async () => {
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		write("b.txt", "b1\n");
		const before = head();
		await expect(commitFiles(repo, { files: ["b.txt"], revision: p.revision, message: "x" })).rejects.toThrow();
		expect(head()).toBe(before);
	});

	it("runs the pre-commit hook", async () => {
		hook("pre-commit", 'echo ran > "$(git rev-parse --git-dir)/hook-ran"');
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		await commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "hooked" });
		expect(readFileSync(join(repo, ".git", "hook-ran"), "utf8").trim()).toBe("ran");
	});

	it("rejects and commits nothing when a hook fails, leaving the changes in place", async () => {
		hook("pre-commit", "echo blocked >&2; exit 1");
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "nope" })).rejects.toThrow(/blocked/);
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("honours a commit-msg hook that rejects the message", async () => {
		hook("commit-msg", "exit 1");
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "bad" })).rejects.toThrow();
		expect(head()).toBe(before);
	});
});

describe("createBranch", () => {
	it("creates and switches to the branch at the current commit, keeping working changes", async () => {
		write("a.txt", "a1\n");
		const before = head();
		await createBranch(repo, "feature/x");
		expect(git("branch", "--show-current")).toBe("feature/x");
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("refuses an existing branch without moving it or HEAD", async () => {
		git("branch", "taken");
		write("a.txt", "a1\n");
		git("commit", "-am", "ahead");
		const taken = git("rev-parse", "taken");
		await expect(createBranch(repo, "taken")).rejects.toThrow();
		expect(git("rev-parse", "taken")).toBe(taken);
		expect(git("branch", "--show-current")).toBe("main");
	});

	it.each(["bad name", "-d", "--orphan", "a..b", "x.lock", "", "ref~1", "-", "--force"])("refuses the invalid name %j", async (name) => {
		await expect(createBranch(repo, name)).rejects.toThrow();
		expect(git("branch", "--show-current")).toBe("main");
		expect(git("branch", "--format=%(refname:short)")).toBe("main");
	});

});
