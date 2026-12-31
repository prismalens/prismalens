// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The row's commit count (#1020): real git on mkdtemp repos, a clone cut from its source's main. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunWorkspace } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceCommits } from "./branch-commits.js";

vi.setConfig({ testTimeout: 20_000 });

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commit = (cwd: string, file: string) => {
	writeFileSync(join(cwd, file), file);
	git(cwd, "add", file);
	git(cwd, "commit", "-q", "-m", file);
};

let root = "";
let source = "";
let clone = "";
let clock = 0;
const ws = (from: string | undefined, dir = clone): RunWorkspace => ({
	layout: "single",
	cwd: dir,
	repos: [
			{
				name: "repo",
				dir,
				sourceKind: "folder",
				url: source,
				subPath: null,
				connectionId: null,
				head: git(dir, "rev-parse", "HEAD"),
				branch: "fix",
				...(from ? { from } : {}),
			},
		],
});
// Each read is a fresh moment, so the few-second cache never answers for an earlier state.
const read = (w: RunWorkspace | null) => workspaceCommits(w, (clock += 60_000));

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-commits-"));
	source = join(root, "source");
	clone = join(root, "clone");
	execFileSync("git", ["init", "-q", "-b", "main", source]);
	for (const d of [source]) {
		git(d, "config", "user.email", "t@example.com");
		git(d, "config", "user.name", "t");
	}
	commit(source, "a");
	execFileSync("git", ["clone", "-q", source, clone]);
	git(clone, "config", "user.email", "t@example.com");
	git(clone, "config", "user.name", "t");
	git(clone, "switch", "-q", "-c", "fix");
	commit(clone, "b");
	commit(clone, "c");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("workspaceCommits", () => {
	it("counts the branch's own commits since its base", async () => {
		expect(await read(ws("main"))).toBe(2);
	});

	it("counts nothing the thread did not make when the remote's branch is rewound", async () => {
		commit(source, "later");
		git(clone, "fetch", "-q");
		const dir = join(root, "worktree");
		git(clone, "worktree", "add", "-q", "--detach", dir, "origin/main");
		const cut = ws("main", dir);
		const started = { ...cut, repos: cut.repos.map((r) => ({ ...r, base: { remote: "origin", branch: "main" } })) };
		git(source, "reset", "-q", "--hard", "HEAD~1");
		git(clone, "fetch", "-q");

		expect(await read(started)).toBe(0);
		commit(dir, "mine");
		expect(await read(started)).toBe(1);
	});

	it("keeps the count when the base moves on", async () => {
		commit(source, "d");
		git(clone, "fetch", "-q");
		expect(await read(ws("main"))).toBe(2);
	});

	it("keeps the count when the moved base is merged into the branch, reading the base's upstream over a stale local copy", async () => {
		commit(source, "d");
		git(clone, "fetch", "-q");
		git(clone, "merge", "-q", "--no-edit", "origin/main");
		expect(git(clone, "rev-list", "--count", "main..HEAD")).toBe("4");
		expect(await read(ws("main"))).toBe(2);
	});

	it("is null without a recorded base, a base git cannot resolve, or a workspace", async () => {
		expect(await read(ws(undefined))).toBeNull();
		expect(await read(ws("no-such-branch"))).toBeNull();
		expect(await read(null)).toBeNull();
	});

	/** origin/main gains a commit and a merge commit, fetched; local main stays behind. */
	const moveOrigin = () => {
		commit(source, "d");
		git(source, "switch", "-q", "-c", "side");
		commit(source, "e");
		git(source, "switch", "-q", "main");
		git(source, "merge", "-q", "--no-ff", "--no-edit", "side");
		git(clone, "fetch", "-q");
	};

	it("counts 1 for a branch cut from origin/main when a stale local main has no upstream", async () => {
		moveOrigin();
		git(clone, "branch", "--unset-upstream", "main");
		git(clone, "switch", "-q", "--no-track", "-c", "own", "origin/main");
		commit(clone, "f");
		expect(() => git(clone, "rev-parse", "--verify", "-q", "main@{upstream}")).toThrow();
		expect(git(clone, "rev-list", "--count", "--no-merges", "main..HEAD")).toBe("3");
		expect(await read(ws("main"))).toBe(1);
	});

	/** Local main gets two commits origin/main does not have. */
	const aheadOnMain = () => {
		git(clone, "switch", "-q", "main");
		commit(clone, "u1");
		commit(clone, "u2");
		expect(git(clone, "rev-list", "--count", "main@{upstream}..main")).toBe("2");
	};

	it("counts 1 for a branch cut from a local main that has 2 unpushed commits", async () => {
		aheadOnMain();
		git(clone, "switch", "-q", "-c", "own");
		commit(clone, "f");
		expect(await read(ws("main"))).toBe(1);
	});

	it("counts 1 for a detached HEAD cut from a local main that has 2 unpushed commits", async () => {
		aheadOnMain();
		git(clone, "switch", "-q", "--detach", "main");
		commit(clone, "f");
		expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
		expect(await read(ws("main"))).toBe(1);
	});

	it("counts the branch's own 2 commits over the local base when there is no remote", async () => {
		git(clone, "remote", "remove", "origin");
		expect(git(clone, "for-each-ref", "refs/remotes")).toBe("");
		expect(await read(ws("main"))).toBe(2);
	});

	it("counts 2 for a thread on main itself with 2 commits not yet on origin/main", async () => {
		aheadOnMain();
		expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
		expect(await read(ws("main"))).toBe(2);
	});

	it("counts the 1 commit a stopped rebase of main itself is at, against origin/main alone", async () => {
		aheadOnMain();
		expect(() =>
			execFileSync("git", ["rebase", "-q", "--exec", "exit 1", "origin/main"], { cwd: clone, stdio: "ignore" }),
		).toThrow();
		expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
		expect(git(clone, "rev-parse", "HEAD")).toBe(git(clone, "rev-parse", "main~1"));
		expect(await read(ws("main"))).toBe(1);
	});

	it("counts over the base branch, not over a tag with its name", async () => {
		git(clone, "tag", "main", "fix");
		expect(await read(ws("main"))).toBe(2);
	});

	it("leaves every ref where it was after reading the count", async () => {
		moveOrigin();
		const before = git(clone, "for-each-ref");
		expect(await read(ws("main"))).toBe(2);
		expect(git(clone, "for-each-ref")).toBe(before);
	});
});
