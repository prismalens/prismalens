// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a thread's changes are measured from: real git, both reads. `origin` is ahead of the
 * project folder, as a checkout nobody pulled is.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunWorkspace, WorktreeRepoChanges } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { canMeasureFrom, changesBases } from "./changes-base.js";
import { baseEnv, readWorktreeChanges } from "./worktree-changes.js";
import { readScopedChanges } from "./worktree-scopes.js";
import { forgetNow, openStore } from "./worktree-snapshots.js";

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

type Repo = RunWorkspace["repos"][number];

function workspace(over: Partial<Repo> = {}): RunWorkspace {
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
				...over,
			},
		],
	};
}

/** The base and paths of both reads: the plain one and scope "all". */
async function changes(over: Partial<Repo> = {}) {
	const of = (repo: WorktreeRepoChanges | undefined) => {
		if (repo?.state !== "ok") throw new Error(`not ok: ${JSON.stringify(repo)}`);
		return { base: repo.base, files: repo.files.map((f) => f.path).sort() };
	};
	const ctx = { runId, running: false, canWrite: true, roots: [loc] };
	const plain = await readWorktreeChanges(workspace(over), { roots: [loc] });
	const all = await readScopedChanges(workspace(over), "all", undefined, ctx);
	return { plain: of(plain.repos[0]), all: of(all.repos[0]) };
}

/** The branch scope "all" says it measured from. */
async function against(over: Partial<Repo> = {}) {
	const ctx = { runId, running: false, canWrite: true, roots: [loc] };
	const { repos } = await readScopedChanges(workspace(over), "all", undefined, ctx);
	const [repo] = repos;
	if (repo?.state !== "ok") throw new Error(`not ok: ${JSON.stringify(repo)}`);
	return repo.scoped?.against;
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

describe("What a thread's changes are measured from", () => {
	it("lists exactly the two files committed after git pull --rebase onto a newer main", async () => {
		addWorktree();
		const tip = originMovesOn();
		git(["pull", "-q", "--rebase", "origin", "main"]);
		commit("mine-1.txt");
		commit("mine-2.txt");

		expect(await changes()).toEqual(both(tip, ["mine-1.txt", "mine-2.txt"]));
		expect(await against()).toEqual({ name: "main", picked: false, contained: false });
	});

	it("lists nothing committed once the base holds the thread's work, only what is uncommitted", async () => {
		addWorktree();
		const mine = commit("mine.txt");
		git(["push", "-q", "origin", "pl/thread:refs/heads/landing"]);
		git(["merge", "-q", "--no-ff", "-m", "merge", "landing"], origin);
		git(["fetch", "-q", "origin"]);

		expect(await changes()).toEqual(both(mine, []));
		expect(await against()).toEqual({ name: "main", picked: false, contained: true });

		writeFileSync(join(run, "new.txt"), "new\n");
		// Reads under two seconds apart share a snapshot, taken here before the file was.
		forgetNow(await openStore(runId, 0, workspace().repos[0]!, [loc]));
		expect(await changes()).toEqual(both(mine, ["new.txt"]));
	});

	it("measures from the start commit, naming no branch, when none is found", async () => {
		git(["remote", "remove", "origin"], project);
		git(["branch", "-m", "main", "trunk"], project);
		addWorktree();
		commit("mine.txt");
		git(["switch", "-q", "--detach"], project);
		git(["branch", "-D", "trunk"], project);

		expect(await changes()).toEqual(both(start, ["mine.txt"]));
		expect(await against()).toBe(null);
	});

	it("measures from the default branch when the one the thread was cut from is gone", async () => {
		git(["remote", "set-head", "origin", "main"], project);
		addWorktree();
		commit("mine.txt");

		expect(await against({ from: "gone" })).toEqual({
			name: "main",
			picked: false,
			contained: false,
		});
	});

	it("measures from the branch the person picked, and from the automatic one once that is gone", async () => {
		git(["switch", "-q", "-c", "release"], project);
		const release = commit("release.txt", project);
		git(["switch", "-q", "main"], project);
		addWorktree();
		git(["merge", "-q", "--ff-only", "release"]);
		commit("mine.txt");
		const pick = { changesBase: "release" };

		expect(await changes()).toEqual(both(start, ["mine.txt", "release.txt"]));
		expect(await changes(pick)).toEqual(both(release, ["mine.txt"]));
		expect(await against(pick)).toEqual({ name: "release", picked: true, contained: false });

		git(["branch", "-D", "release"], project);
		expect(await changes(pick)).toEqual(both(start, ["mine.txt", "release.txt"]));
		expect(await against(pick)).toEqual({
			name: "main",
			picked: false,
			contained: false,
			gone: "release",
		});
	});

	it("offers the other branches by name, and refuses one that is missing or shares no commit", async () => {
		addWorktree();
		git(["switch", "-q", "-c", "far"], origin);
		commit("far.txt", origin);
		git(["fetch", "-q", "origin"]);
		git(["switch", "-q", "--orphan", "island"], project);
		commit("island.txt", project);
		git(["switch", "-q", "main"], project);
		const repo = workspace().repos[0] as Repo;
		const bases = (query: string, limit = 10) => changesBases(run, repo, baseEnv(), query, limit);

		const all = await bases("");
		expect({ ...all, branches: all.branches.map((b) => b.name).sort() }).toEqual({
			automatic: "main",
			branches: ["far", "island", "main"],
			more: false,
		});
		expect(await bases("FA")).toEqual({
			automatic: "main",
			branches: [{ name: "far", remote: true }],
			more: false,
		});
		expect((await bases("", 1)).more).toBe(true);
		expect(await canMeasureFrom(run, "far", baseEnv())).toBe(true);
		expect(await canMeasureFrom(run, "island", baseEnv())).toBe(false);
		expect(await canMeasureFrom(run, "missing", baseEnv())).toBe(false);
		expect(await canMeasureFrom(run, "m*", baseEnv())).toBe(false);
	});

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

	it("works without a remote", async () => {
		git(["remote", "remove", "origin"], project);
		addWorktree();
		commit("mine.txt");

		expect(await changes()).toEqual(both(start, ["mine.txt"]));
	});

	it("works without a remote, from another local base", async () => {
		git(["remote", "remove", "origin"], project);
		git(["switch", "-q", "-c", "release"], project);
		const release = commit("release.txt", project);
		git(["switch", "-q", "main"], project);
		addWorktree();
		git(["switch", "-q", "-c", "fix", "release"]);
		commit("mine.txt");
		const repo = workspace().repos[0] as Repo;

		expect(await changes()).toEqual(both(release, ["mine.txt"]));
		expect(await against()).toEqual({ name: "release", picked: false, contained: false });
		expect((await changesBases(run, repo, baseEnv(), "", 10)).automatic).toBe("release");
	});

	it("measures from the remote branch when git keeps no reflog", async () => {
		addWorktree(["core.logAllRefUpdates=false"]);
		const tip = originMovesOn();
		git(["fetch", "-q", "origin"]);
		git(["switch", "-q", "--detach", "origin/main"]);

		expect(await changes()).toEqual(both(tip, []));
	});
});
