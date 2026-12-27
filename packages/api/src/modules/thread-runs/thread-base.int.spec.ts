// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Changes after a thread's HEAD moves off the commit its worktree started at: real git, both
 * reads. `origin` is ahead of the project folder, as a checkout nobody pulled is.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunWorkspace, WorktreeRepoChanges } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { readWorktreeChanges } from "./worktree-changes.js";
import { readScopedChanges } from "./worktree-scopes.js";

vi.setConfig({ testTimeout: 71_000 }); // slowest test 23460 ms; 3x, rounded up to the second (#1154)

let tmp: string;
let origin: string;
let project: string;
let loc: string;
let run: string;
let start: string;
let restoreHome: () => void;
const runId = "11111111-2222-4333-8444-555555555555";

function git(args: string[], cwd = run): string {
	return execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function commit(file: string, cwd = run): string {
	writeFileSync(join(cwd, file), `${file}\n`);
	git(["add", "-A"], cwd);
	git(["commit", "-q", "-m", file], cwd);
	return git(["rev-parse", "HEAD"], cwd);
}

/** `origin` gains commits the project folder has not fetched; returns its new tip. */
function originMovesOn(): string {
	commit("upstream-1.txt", origin);
	return commit("upstream-2.txt", origin);
}

function workspace(): RunWorkspace {
	return {
		layout: "single",
		cwd: run,
		repos: [
			{
				name: "repo",
				dir: run,
				sourceKind: "folder",
				url: project,
				subPath: null,
				connectionId: null,
				head: start,
				branch: "pl/thread",
				from: "main",
			},
		],
	};
}

/** The base and paths of both reads: the plain one and scope "all". */
async function changes() {
	const of = (repo: WorktreeRepoChanges | undefined) => {
		if (repo?.state !== "ok") throw new Error(`not ok: ${JSON.stringify(repo)}`);
		return { base: repo.base, files: repo.files.map((f) => f.path).sort() };
	};
	const ctx = { runId, running: false, canWrite: true, roots: [loc] };
	const plain = await readWorktreeChanges(workspace(), { roots: [loc] });
	const all = await readScopedChanges(workspace(), "all", undefined, ctx);
	return { plain: of(plain.repos[0]), all: of(all.repos[0]) };
}

const both = (base: string, files: string[]) => ({
	plain: { base, files },
	all: { base, files },
});

function addWorktree(config: string[] = []) {
	for (const c of config) git(["config", ...c.split("=")], project);
	start = git(["rev-parse", "HEAD"], project);
	git(["worktree", "add", "-q", "-b", "pl/thread", run, start], project);
}

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-base-spec-"));
	restoreHome = openTestHome(join(tmp, "data")).restore;
	origin = join(tmp, "origin");
	project = join(tmp, "project");
	loc = join(tmp, "wt");
	run = join(loc, `pl-${runId}`);
	mkdirSync(loc, { recursive: true });
	git(["init", "-q", "-b", "main", origin], tmp);
	git(["config", "core.autocrlf", "false"], origin);
	commit("one.txt", origin);
	git(["clone", "-q", "-c", "core.autocrlf=false", origin, project], tmp);
}, 30_000);

afterEach(() => {
	restoreHome();
	rmSync(tmp, { recursive: true, force: true });
});

describe("Changes after the thread's base moves", () => {
	it("shows only the cherry-picked files and uncommitted edits after a switch to the newer remote branch", async () => {
		addWorktree();
		git(["switch", "-q", "-c", "elsewhere", "origin/main"], project);
		commit("picked-1.txt", project);
		writeFileSync(join(project, "picked-2.txt"), "2\n");
		git(["add", "-A"], project);
		git(["commit", "-q", "--amend", "--no-edit"], project);
		const picked = git(["rev-parse", "HEAD"], project);
		const tip = originMovesOn();
		git(["fetch", "-q", "origin"]);
		git(["switch", "-q", "-c", "fix", "origin/main"]);
		git(["cherry-pick", picked]);
		writeFileSync(join(run, "one.txt"), "edited\n");
		writeFileSync(join(run, "new.txt"), "new\n");

		expect(await changes()).toEqual(
			both(tip, ["new.txt", "one.txt", "picked-1.txt", "picked-2.txt"]),
		);
	});

	it("keeps the start commit for a branch that stayed on its base", async () => {
		addWorktree();
		commit("mine.txt");
		originMovesOn();
		git(["fetch", "-q", "origin"]);
		writeFileSync(join(run, "one.txt"), "edited\n");

		expect(await changes()).toEqual(both(start, ["mine.txt", "one.txt"]));
	});

	it("leaves out what a merge of the newer base brought in", async () => {
		addWorktree();
		commit("mine.txt");
		const tip = originMovesOn();
		git(["fetch", "-q", "origin"]);
		git(["merge", "-q", "--no-edit", "origin/main"]);

		expect(await changes()).toEqual(both(tip, ["mine.txt"]));
	});

	it("keeps what a side branch of the thread's own brought in through a merge", async () => {
		addWorktree();
		commit("mine.txt");
		git(["switch", "-q", "-c", "side", start], project);
		commit("side.txt", project);
		git(["merge", "-q", "--no-edit", "side"]);

		expect(await changes()).toEqual(both(start, ["mine.txt", "side.txt"]));
	});

	it("follows a rebase onto the newer base", async () => {
		addWorktree();
		commit("mine.txt");
		const tip = originMovesOn();
		git(["fetch", "-q", "origin"]);
		git(["rebase", "-q", "origin/main"]);

		expect(await changes()).toEqual(both(tip, ["mine.txt"]));
	});

	it("keeps the thread's work when someone else's commit lands on top of it", async () => {
		addWorktree();
		commit("mine.txt");
		git(["push", "-q", "origin", "pl/thread"]);
		git(["switch", "-q", "pl/thread"], origin);
		commit("theirs.txt", origin);
		git(["pull", "-q", "--ff-only", "origin", "pl/thread"]);

		expect(await changes()).toEqual(both(start, ["mine.txt", "theirs.txt"]));
	});

	it("shows nothing committed when the thread only moved to another commit", async () => {
		addWorktree();
		const tip = originMovesOn();
		git(["fetch", "-q", "origin"]);
		git(["switch", "-q", "--detach", "origin/main"]);

		expect(await changes()).toEqual(both(tip, []));
	});

	it("works without a remote, from another local base", async () => {
		git(["remote", "remove", "origin"], project);
		git(["switch", "-q", "-c", "release"], project);
		const release = commit("release.txt", project);
		git(["switch", "-q", "main"], project);
		addWorktree();
		git(["switch", "-q", "-c", "fix", "release"]);
		commit("mine.txt");

		expect(await changes()).toEqual(both(release, ["mine.txt"]));
	});

	it("measures from the merge base with the start commit when git keeps no reflog", async () => {
		addWorktree(["core.logAllRefUpdates=false"]);
		originMovesOn();
		git(["fetch", "-q", "origin"]);
		git(["switch", "-q", "--detach", "origin/main"]);

		expect(await changes()).toEqual(both(start, ["upstream-1.txt", "upstream-2.txt"]));
	});
});
