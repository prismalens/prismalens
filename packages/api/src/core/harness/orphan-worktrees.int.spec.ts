// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Old run worktrees no database row names are cleaned only when nothing would be lost (#1487), on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMirrorLocations } from "./mirror-location.js";
import { mirrorPathFor, RepoSourceService } from "./repo-source.service.js";
import { cleanOrphanWorktrees } from "./run-worktree.js";

vi.setConfig({ testTimeout: 27_000 });

const HOUR = 3_600_000;

const GIT_ENV = {
	...process.env,
	GIT_TERMINAL_PROMPT: "0",
	GIT_AUTHOR_NAME: "T",
	GIT_AUTHOR_EMAIL: "t@t.local",
	GIT_COMMITTER_NAME: "T",
	GIT_COMMITTER_EMAIL: "t@t.local",
};
const git = (args: string[], cwd: string) =>
	execFileSync("git", args, { cwd, env: GIT_ENV }).toString().trim();

let tmp: string;
let root: string;
let repo: string;
const now = Date.now();

beforeEach(() => {
	tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-orphan-")));
	root = join(tmp, "runs");
	mkdirSync(root);
	const remote = join(tmp, "remote.git");
	repo = join(tmp, "repo");
	git(["init", "-q", "--bare", "-b", "main", remote], tmp);
	git(["init", "-q", "-b", "main", repo], tmp);
	writeFileSync(join(repo, "a.txt"), "v1");
	mkdirSync(join(repo, "nested"));
	writeFileSync(join(repo, "nested", "b.txt"), "a longer second file\n");
	git(["add", "."], repo);
	git(["commit", "-q", "-m", "init"], repo);
	git(["remote", "add", "origin", remote], repo);
	git(["push", "-q", "origin", "main"], repo);
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

/** A detached worktree locked for run `id`, as a run's workspace is. */
function worktree(id: string, parent = root, name = `pl-${id}`): string {
	const dir = join(parent, name);
	git(["worktree", "add", "-q", "--detach", dir, "HEAD"], repo);
	git(["worktree", "lock", "--reason", `prismalens run ${id}`, dir], repo);
	return dir;
}

/** Sets the folder's mtime; call after the last write into it. */
function age(dir: string, hours: number): void {
	const at = new Date(now - hours * HOUR);
	utimesSync(dir, at, at);
}

function logicalBytes(dir: string): number {
	return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
		const path = join(dir, entry.name);
		return sum + (entry.isDirectory() ? logicalBytes(path) : lstatSync(path).size);
	}, 0);
}

const registered = (dir: string) =>
	git(["worktree", "list", "--porcelain"], repo)
		.split(/\r?\n/)
		.includes(`worktree ${dir.replaceAll("\\", "/")}`);

const adminDir = (name: string) => join(repo, ".git", "worktrees", name);

const everyRowMissing = async () => true;

function expectUntouched(dir: string): void {
	expect(readFileSync(join(dir, "nested", "b.txt"), "utf8").trim()).toBe(
		"a longer second file",
	);
	expect(registered(dir)).toBe(true);
}

describe("cleanOrphanWorktrees", () => {
	it("removes old clean pushed orphans from disk and git, and counts their exact file bytes", async () => {
		const first = worktree("run1");
		const second = worktree("run2");
		age(first, 25);
		age(second, 72);
		const expected = logicalBytes(first) + logicalBytes(second);
		const asked: string[] = [];
		expect([registered(first), registered(second)]).toEqual([true, true]);

		const result = await cleanOrphanWorktrees(
			[root],
			async (id) => {
				asked.push(id);
				return true;
			},
			now,
		);

		expect(result).toEqual({ bytes: expected, skipped: [] });
		expect(asked.sort()).toEqual(["run1", "run2"]);
		expect([existsSync(first), existsSync(second)]).toEqual([false, false]);
		expect([registered(first), registered(second)]).toEqual([false, false]);
		expect([existsSync(adminDir("pl-run1")), existsSync(adminDir("pl-run2"))]).toEqual([
			false,
			false,
		]);
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("v1");
	});

	it("removes a worktree whose HEAD is an ancestor of a remote branch", async () => {
		const dir = worktree("behind");
		writeFileSync(join(repo, "a.txt"), "v2");
		git(["commit", "-q", "-am", "ahead"], repo);
		git(["push", "-q", "origin", "main"], repo);
		age(dir, 25);
		const expected = logicalBytes(dir);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect(result).toEqual({ bytes: expected, skipped: [] });
		expect([existsSync(dir), registered(dir)]).toEqual([false, false]);
	});

	it.each([
		{
			state: "a modified tracked file",
			change: (dir: string) => writeFileSync(join(dir, "a.txt"), "edited"),
			file: "a.txt",
			content: "edited",
		},
		{
			state: "a staged file",
			change: (dir: string) => {
				writeFileSync(join(dir, "staged.txt"), "staged");
				git(["add", "staged.txt"], dir);
			},
			file: "staged.txt",
			content: "staged",
		},
		{
			state: "an untracked file",
			change: (dir: string) => writeFileSync(join(dir, "new.txt"), "untracked"),
			file: "new.txt",
			content: "untracked",
		},
		{
			state: "a commit no remote ref reaches, though a local branch does",
			change: (dir: string) => {
				writeFileSync(join(dir, "a.txt"), "local only");
				git(["commit", "-q", "-am", "local"], dir);
				git(["branch", "pl/kept"], dir);
			},
			file: "a.txt",
			content: "local only",
		},
	])("keeps a worktree with $state and names the command to remove it", async ({ change, file, content }) => {
		const dir = worktree("kept");
		change(dir);
		age(dir, 25);
		const head = git(["rev-parse", "HEAD"], dir);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect(result.bytes).toBe(0);
		expect(result.skipped.map((s) => s.path)).toEqual([dir]);
		expect(result.skipped[0]?.command).toMatch(/\bgit\b.*\bworktree remove\b/);
		expect(result.skipped[0]?.command).toContain(dir);
		expect(readFileSync(join(dir, file), "utf8")).toBe(content);
		expect(git(["rev-parse", "HEAD"], dir)).toBe(head);
		expect(registered(dir)).toBe(true);
	});

	it("leaves a worktree modified under 24 hours ago", async () => {
		const dir = worktree("young");
		age(dir, 23);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect(result).toEqual({ bytes: 0, skipped: [] });
		expectUntouched(dir);
	});

	it("leaves a worktree whose run still has a database row", async () => {
		const dir = worktree("rowed");
		age(dir, 25);

		const result = await cleanOrphanWorktrees([root], async (id) => id !== "rowed", now);

		expect(result).toEqual({ bytes: 0, skipped: [] });
		expectUntouched(dir);
	});

	it("leaves a worktree whose folder is not named pl-*", async () => {
		const dir = worktree("plain", root, "other-plain");
		age(dir, 25);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect(result).toEqual({ bytes: 0, skipped: [] });
		expectUntouched(dir);
	});

	it("leaves a worktree under a root it was not given", async () => {
		const elsewhere = join(tmp, "elsewhere");
		mkdirSync(elsewhere);
		const dir = worktree("foreign", elsewhere);
		age(dir, 25);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect(result).toEqual({ bytes: 0, skipped: [] });
		expectUntouched(dir);
	});

	it("skips a run folder that became a link to an outside folder while its row was looked up", async () => {
		const outside = join(tmp, "outside");
		mkdirSync(outside);
		const child = worktree("swapped", outside, "repo-a");
		age(child, 25);
		const folder = join(root, "pl-swapped");
		mkdirSync(folder);

		const result = await cleanOrphanWorktrees(
			[root],
			async () => {
				rmSync(folder, { recursive: true });
				symlinkSync(outside, folder, "junction");
				return true;
			},
			now,
		);

		expect(lstatSync(folder).isSymbolicLink()).toBe(true);
		expect(existsSync(child)).toBe(true);
		expectUntouched(child);
		expect(result).toEqual({ bytes: 0, skipped: [] });
	});
});

describe("cleanOrphanWorktrees on a URL's managed mirror", () => {
	const url = "https://git.test/remote.git";
	let restoreHome: () => void;

	beforeEach(() => {
		// A short URL read from `tmp`, so the managed clone and fetch stay local.
		const config = join(tmp, "gitconfig");
		const base = `file://${tmp.replaceAll("\\", "/")}/`;
		git(["config", "--file", config, `url.${base}.insteadOf`, "https://git.test/"], tmp);
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		restoreHome = openTestHome(join(tmp, "app")).restore;
		setMirrorLocations(null);
	});

	afterEach(() => {
		restoreHome();
		vi.unstubAllEnvs();
	});

	const mirrorDir = () => mirrorPathFor(url, join(tmp, "app", "repos"));
	const sync = () =>
		new RepoSourceService().validate({ kind: "url", source: url, defaultBranch: "main" });
	const recordedTips = () =>
		readFileSync(join(mirrorDir(), "prismalens-upstream-tips"), "utf8")
			.split(/\r?\n/)
			.filter(Boolean);

	function commit(dir: string, content: string): string {
		writeFileSync(join(dir, "a.txt"), content);
		git(["commit", "-q", "-am", content], dir);
		return git(["rev-parse", "HEAD"], dir);
	}

	function mirrorWorktree(id: string, at: string): string {
		const dir = join(root, `pl-${id}`);
		git(["worktree", "add", "-q", "--detach", dir, at], mirrorDir());
		git(["worktree", "lock", "--reason", `prismalens run ${id}`, dir], mirrorDir());
		return dir;
	}

	const mirrorWorktrees = () =>
		git(["worktree", "list", "--porcelain"], mirrorDir())
			.split(/\r?\n/)
			.filter((line) => line.startsWith("worktree ") && line.includes("/runs/pl-"))
			.map((line) => line.slice("worktree ".length))
			.sort();

	const slashed = (dirs: string[]) => dirs.map((d) => d.replaceAll("\\", "/")).sort();

	it("records the upstream tips after the managed clone and again after a refresh", async () => {
		const first = git(["rev-parse", "HEAD"], repo);
		expect((await sync()).head).toBe(first);
		expect(recordedTips()).toEqual([first]);

		const second = commit(repo, "v2");
		git(["push", "-q", "origin", "main"], repo);

		expect((await sync()).head).toBe(second);
		expect(recordedTips()).toContain(second);
	});

	it("removes clean worktrees at a recorded tip or its ancestor, and keeps local-only commits, detached or branched", async () => {
		await sync();
		// Pushed together, so `between` is never a tip at any sync: only ancestry covers it.
		const between = commit(repo, "v2");
		const tip = commit(repo, "v3");
		git(["push", "-q", "origin", "main"], repo);
		expect((await sync()).head).toBe(tip);

		const ancestor = mirrorWorktree("ancestor", between);
		const current = mirrorWorktree("current", tip);
		const detached = mirrorWorktree("detached", tip);
		const branched = mirrorWorktree("branched", tip);
		const detachedHead = commit(detached, "detached local");
		git(["switch", "-q", "-c", "local-only"], branched);
		const branchedHead = commit(branched, "branched local");
		for (const dir of [ancestor, current, detached, branched]) age(dir, 25);
		const expected = logicalBytes(ancestor) + logicalBytes(current);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect([ancestor, current, detached, branched].map((d) => existsSync(d))).toEqual([
			false,
			false,
			true,
			true,
		]);
		expect(mirrorWorktrees()).toEqual(slashed([detached, branched]));
		expect(result.bytes).toBe(expected);
		expect(result.skipped.map((s) => s.path).sort()).toEqual([branched, detached]);
		expect(git(["rev-parse", "HEAD"], detached)).toBe(detachedHead);
		expect(git(["rev-parse", "refs/heads/local-only"], mirrorDir())).toBe(branchedHead);
	});

	it("lists a clean worktree as skipped, and keeps it, when no upstream tips were recorded", async () => {
		const head = (await sync()).head;
		// A copy cloned before tips were recorded has no such file.
		rmSync(join(mirrorDir(), "prismalens-upstream-tips"), { force: true });
		const dir = mirrorWorktree("unproven", head);
		age(dir, 25);

		const result = await cleanOrphanWorktrees([root], everyRowMissing, now);

		expect(existsSync(dir)).toBe(true);
		expect(mirrorWorktrees()).toEqual(slashed([dir]));
		expect(result.bytes).toBe(0);
		expect(result.skipped.map((s) => s.path)).toEqual([dir]);
		expect(result.skipped[0]?.command).toMatch(/\bgit\b.*\bworktree remove\b/);
		expect(result.skipped[0]?.command).toContain(dir);
		expect(git(["rev-parse", "HEAD"], dir)).toBe(head);
	});
});
