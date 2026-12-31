// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A clean-up never takes a commit or a stash that exists nowhere else, on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../../host/logger/index.js";
import {
	setMirrorLocations,
	sweepOldMirrors,
	sweepUnusedMirrors,
} from "./mirror-location.js";
import { mirrorPathFor, RepoSourceService } from "./repo-source.service.js";
import {
	cleanOrphanWorktrees,
	releaseWorktreesIn,
	setRunWorkspaceSource,
} from "./run-worktree.js";

vi.setConfig({ testTimeout: 27_000 });

const GIT_ENV: NodeJS.ProcessEnv = {
	...process.env,
	GIT_TERMINAL_PROMPT: "0",
	GIT_EDITOR: "true",
	GIT_AUTHOR_NAME: "T",
	GIT_AUTHOR_EMAIL: "t@t.local",
	GIT_COMMITTER_NAME: "T",
	GIT_COMMITTER_EMAIL: "t@t.local",
};
const git = (args: string[], cwd: string, env: Record<string, string> = {}) =>
	execFileSync("git", args, {
		cwd,
		env: { ...GIT_ENV, ...env },
		stdio: ["ignore", "pipe", "pipe"],
	})
		.toString()
		.trim();

const URL = "https://git.test/remote.git";
let tmp: string;
let work: string;
let restoreHome: () => void;

function commit(dir: string, name: string, content = name): string {
	writeFileSync(join(dir, `${name}.txt`), content);
	git(["add", "."], dir);
	git(["commit", "-q", "-m", name], dir);
	return git(["rev-parse", "HEAD"], dir);
}

const reachable = (repo: string, sha: string) =>
	git(["rev-list", "--all"], repo).split(/\r?\n/).includes(sha);

const headLog = (ws: string) =>
	resolve(ws, git(["rev-parse", "--git-path", "logs/HEAD"], ws));

/** Stops the rebase after its first commit, as an agent that is cut off there would. */
function rebaseHalfway(ws: string, onto: string) {
	// Node edits the list: macOS's sed takes `-i` and `a` differently from GNU's.
	const editor = join(tmp, "break-after-first.mjs");
	writeFileSync(
		editor,
		'import { readFileSync, writeFileSync } from "node:fs";\nconst [first, ...rest] = readFileSync(process.argv[2], "utf8").split("\\n");\nwriteFileSync(process.argv[2], [first, "break", ...rest].join("\\n"));\n',
	);
	const quoted = [process.execPath, editor].map((p) => `"${p.replaceAll("\\", "/")}"`);
	git(["rebase", "-q", "-i", onto], ws, { GIT_SEQUENCE_EDITOR: quoted.join(" ") });
}

const checkout = (dest: string, source: object) =>
	new RepoSourceService().snapshot(source as never, dest, undefined, undefined, "r1");

beforeEach(() => {
	tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-left-")));
	const config = join(tmp, "gitconfig");
	const base = `file://${tmp.replaceAll("\\", "/")}/`;
	git(["config", "--file", config, `url.${base}.insteadOf`, "https://git.test/"], tmp);
	git(["config", "--file", config, "core.autocrlf", "false"], tmp);
	vi.stubEnv("GIT_CONFIG_GLOBAL", config);
	GIT_ENV.GIT_CONFIG_GLOBAL = config;
	restoreHome = openTestHome(join(tmp, "app")).restore;
	setMirrorLocations(null);
	setRunWorkspaceSource({
		global: () => ({
			...DEFAULT_RUN_WORKSPACE_SETTINGS,
			retention: { kind: "remove-unless-changed" },
		}),
		override: () => undefined,
		locations: () => [],
		record: () => {},
	});
	work = join(tmp, "work");
	git(["init", "-q", "-b", "main", work], tmp);
	commit(work, "init");
});

afterEach(() => {
	vi.restoreAllMocks();
	setRunWorkspaceSource(null);
	setMirrorLocations(null);
	restoreHome();
	vi.unstubAllEnvs();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

/** A thread's worktree of the person's own repository, on no branch, with `next` one commit ahead. */
async function detached() {
	const ws = join(tmp, "ws", "pl-r1");
	await checkout(ws, { kind: "path", source: work, defaultBranch: "main" });
	git(["checkout", "-q", "--detach"], ws);
	const start = git(["rev-parse", "HEAD"], ws);
	git(["checkout", "-q", "-b", "next"], work);
	commit(work, "upstream");
	return { ws, start };
}

describe("commits a worktree leaves behind, in the person's own repository", () => {
	it.each([
		{
			left: "a checkout",
			leave: (ws: string, start: string) => {
				const sha = commit(ws, "mine");
				git(["checkout", "-q", start], ws);
				return sha;
			},
		},
		{
			left: "a switch",
			leave: (ws: string) => {
				const sha = commit(ws, "mine");
				git(["switch", "-q", "--detach", "next"], ws);
				return sha;
			},
		},
		{
			left: "a reset",
			leave: (ws: string, start: string) => {
				const sha = commit(ws, "mine");
				git(["reset", "-q", "--hard", start], ws);
				return sha;
			},
		},
		{
			left: "a rebase with no branch that was quit before it carried the commit over",
			leave: (ws: string) => {
				commit(ws, "first");
				const sha = commit(ws, "mine");
				rebaseHalfway(ws, "next");
				git(["rebase", "--quit"], ws);
				git(["branch", "carried"], ws);
				return sha;
			},
		},
		{
			left: "a rebase that is still going",
			leave: (ws: string) => {
				commit(ws, "first");
				const sha = commit(ws, "mine");
				rebaseHalfway(ws, "next");
				git(["branch", "carried"], ws);
				return sha;
			},
		},
	])("keeps the folder when $left left a commit nowhere else", async ({ leave }) => {
		const { ws, start } = await detached();
		const sha = leave(ws, start);
		expect(git(["status", "--porcelain"], ws)).toBe("");
		expect(reachable(work, sha)).toBe(false);

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(true);
		expect(git(["cat-file", "-t", sha], ws)).toBe("commit");
	});

	it.each([
		{
			how: "amended",
			rewrite: (ws: string) => {
				const old = commit(ws, "mine");
				git(["commit", "-q", "--amend", "-m", "better"], ws);
				return old;
			},
		},
		{
			how: "left, taken up again and then amended",
			rewrite: (ws: string, start: string) => {
				const old = commit(ws, "mine");
				git(["checkout", "-q", start], ws);
				git(["checkout", "-q", old], ws);
				git(["commit", "-q", "--amend", "-m", "better"], ws);
				return old;
			},
		},
		{
			how: "rebased with no branch checked out",
			rewrite: (ws: string) => {
				commit(ws, "first");
				const old = commit(ws, "mine");
				git(["rebase", "-q", "next"], ws);
				return old;
			},
		},
		{
			how: "rebased on a branch, a conflict solved on the way",
			rewrite: (ws: string) => {
				git(["switch", "-q", "-c", "feature"], ws);
				const old = commit(ws, "upstream", "mine");
				expect(() => git(["rebase", "-q", "next"], ws)).toThrow();
				writeFileSync(join(ws, "upstream.txt"), "both");
				git(["add", "."], ws);
				git(["rebase", "--continue"], ws);
				return old;
			},
		},
		{
			how: "rebased on a branch with the apply backend, a conflict solved on the way",
			rewrite: (ws: string) => {
				git(["switch", "-q", "-c", "feature"], ws);
				const old = commit(ws, "upstream", "mine");
				expect(() => git(["rebase", "-q", "--apply", "next"], ws)).toThrow();
				writeFileSync(join(ws, "upstream.txt"), "both");
				git(["add", "."], ws);
				git(["rebase", "--continue"], ws);
				return old;
			},
		},
		{
			how: "rebased on a branch by a pull, a conflict solved on the way",
			rewrite: (ws: string) => {
				git(["switch", "-q", "-c", "feature"], ws);
				const old = commit(ws, "upstream", "mine");
				expect(() => git(["pull", "-q", "--rebase", ".", "next"], ws)).toThrow();
				writeFileSync(join(ws, "upstream.txt"), "both");
				git(["add", "."], ws);
				git(["rebase", "--continue"], ws);
				return old;
			},
		},
	])("removes the folder when the only commit nowhere else was $how", async ({ rewrite }) => {
		const { ws, start } = await detached();
		const old = rewrite(ws, start);
		git(["branch", "-f", "saved"], ws);
		expect(reachable(work, old)).toBe(false);

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(false);
		expect(reachable(work, old)).toBe(false);
	});

	it("removes the folder when the commit it left is on a branch", async () => {
		const { ws, start } = await detached();
		const sha = commit(ws, "mine");
		git(["branch", "saved"], ws);
		git(["checkout", "-q", start], ws);

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(false);
		expect(reachable(work, sha)).toBe(true);
	});

	/** A worktree that left the commit `sha`, with git's record of where it stood deleted. */
	async function withoutRecord() {
		const { ws, start } = await detached();
		const sha = commit(ws, "mine");
		git(["checkout", "-q", start], ws);
		const log = headLog(ws);
		expect(readFileSync(log, "utf8")).toContain(sha);
		rmSync(log);
		return { ws, start, sha, log };
	}

	it("keeps the folder when git's record of where it stood is missing", async () => {
		const { ws } = await withoutRecord();

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(true);
	});

	it("keeps the folder when git's record of where it stood was deleted and started again", async () => {
		const { ws, start, sha, log } = await withoutRecord();
		git(["checkout", "-q", "--detach", "next"], ws);
		git(["checkout", "-q", "--detach", start], ws);
		expect(readFileSync(log, "utf8")).not.toContain(sha);

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(true);
	});

	/** A worktree that made a commit and left it, and whose own entry for it in git's record has expired since. */
	async function expired(leave: (ws: string, start: string) => void) {
		const { ws, start } = await detached();
		const sha = commit(ws, "mine");
		leave(ws, start);
		git(["reflog", "delete", "HEAD@{1}"], ws);
		expect(git(["log", "-g", "--format=%H", "HEAD", "--"], ws)).not.toContain(sha);
		return { ws, sha };
	}

	describe.each(["files", "reftable"])("in a repository that keeps its refs as %s", (format) => {
		beforeEach(() => {
			rmSync(work, { recursive: true, force: true });
			git(["init", "-q", "-b", "main", `--ref-format=${format}`, work], tmp);
			commit(work, "init");
		});

		it("keeps the folder when only the entry that left a commit still names it", async () => {
			const { ws, sha } = await expired((dir, start) => git(["checkout", "-q", start], dir));

			await releaseWorktreesIn(ws, undefined, "keep-work");

			expect(existsSync(ws)).toBe(true);
			expect(git(["cat-file", "-t", sha], ws)).toBe("commit");
		});

		it("removes the folder when the commit whose entry expired is on a branch", async () => {
			const { ws, sha } = await expired((dir, start) => {
				git(["branch", "saved"], dir);
				git(["checkout", "-q", start], dir);
			});

			await releaseWorktreesIn(ws, undefined, "keep-work");

			expect(existsSync(ws)).toBe(false);
			expect(reachable(work, sha)).toBe(true);
		});

		it("removes an unchanged folder", async () => {
			const { ws } = await detached();

			await releaseWorktreesIn(ws, undefined, "keep-work");

			expect(existsSync(ws)).toBe(false);
		});
	});

	it("removes the folder when the commit whose entry expired was amended", async () => {
		const { ws } = await expired((dir) => {
			git(["commit", "-q", "--amend", "-m", "better"], dir);
			git(["branch", "saved"], dir);
		});

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(false);
	});

	it("keeps a deleted thread's worktree that left a commit nowhere else", async () => {
		const runs = join(tmp, "runs");
		const dir = join(runs, "pl-gone");
		const bare = join(tmp, "origin.git");
		git(["clone", "-q", "--bare", work, bare], tmp);
		git(["remote", "add", "origin", bare], work);
		git(["fetch", "-q", "origin"], work);
		git(["worktree", "add", "-q", "--detach", dir, "HEAD"], work);
		git(["worktree", "lock", "--reason", "prismalens run gone", dir], work);
		const start = git(["rev-parse", "HEAD"], dir);
		const sha = commit(dir, "mine");
		git(["checkout", "-q", start], dir);
		const now = Date.now();
		const old = new Date(now - 25 * 3_600_000);
		utimesSync(dir, old, old);

		const result = await cleanOrphanWorktrees([runs], async () => true, now);

		expect(result.bytes).toBe(0);
		expect(result.skipped.map((s) => s.path)).toEqual([dir]);
		expect(git(["cat-file", "-t", sha], dir)).toBe("commit");
	});
});

describe("work held only by a copy PrismaLens cloned", () => {
	const mirror = (root = join(tmp, "app", "repos")) => mirrorPathFor(URL, root);
	const cloned = async () => {
		const ws = join(tmp, "ws", "pl-r1");
		if (!existsSync(join(tmp, "remote.git")))
			git(["clone", "-q", "--bare", work, join(tmp, "remote.git")], tmp);
		await checkout(ws, { kind: "url", source: URL, defaultBranch: "main" });
		return ws;
	};
	const unused = () => sweepUnusedMirrors(async () => new Set<string>());
	/** The folder setting moves away from the one the copy is in. */
	const moved = () => {
		setMirrorLocations(join(tmp, "copies"), [join(tmp, "app", "repos")]);
		return sweepOldMirrors();
	};
	const works = [
		{
			work: "a stash",
			make: (ws: string) => {
				writeFileSync(join(ws, "init.txt"), "mine");
				git(["stash"], ws);
				return git(["rev-parse", "refs/stash"], ws);
			},
		},
		{
			work: "a branch no worktree stood on",
			make: (ws: string) => {
				const sha = git(["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "idea"], ws);
				git(["branch", "idea", sha], ws);
				return sha;
			},
		},
	];
	const sweeps = [
		{ when: "no project uses it", sweep: unused, still: undefined, copy: "unused copy" },
		{ when: "the folder setting moved", sweep: moved, still: true, copy: "old copy" },
	];

	it.each(works.flatMap((w) => sweeps.map((s) => ({ ...w, ...s }))))(
		"keeps the copy with $work when $when",
		async ({ make, sweep, still, copy }) => {
			const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
			const ws = await cloned();
			const sha = make(ws);
			await releaseWorktreesIn(ws, undefined, "keep-work");
			expect(existsSync(ws)).toBe(false);

			expect(await sweep()).toEqual(still && [join(tmp, "app", "repos")]);

			expect(git(["cat-file", "-t", sha], mirror())).toBe("commit");
			expect(warn.mock.calls).toEqual([
				[`Kept the ${copy} ${mirror()}: it holds a stash or commits its remote does not have`],
			]);
		},
	);

	it.each(sweeps)("keeps a copy git cannot read when $when", async ({ sweep, copy }) => {
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const ws = await cloned();
		await releaseWorktreesIn(ws, undefined, "keep-work");
		writeFileSync(join(mirror(), "packed-refs"), "not a ref list\n");
		expect(() => git(["for-each-ref"], mirror())).toThrow();

		await sweep();

		expect(existsSync(join(mirror(), "HEAD"))).toBe(true);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain(`Could not clear the ${copy} ${mirror()}: `);
	});

	it.each(sweeps)(
		"deletes a copy whose only extra branch is one its remote has since deleted, when $when",
		async ({ sweep }) => {
			git(["switch", "-q", "-c", "gone"], work);
			commit(work, "theirs");
			git(["switch", "-q", "main"], work);
			const first = await cloned();
			await releaseWorktreesIn(first, undefined, "keep-work");
			git(["branch", "-D", "gone"], join(tmp, "remote.git"));
			await releaseWorktreesIn(await cloned(), undefined, "keep-work");
			expect(git(["branch", "--list", "gone"], mirror())).toContain("gone");

			await sweep();

			expect(existsSync(mirror())).toBe(false);
		},
	);

	it("keeps the worktree when a checkout left a commit nowhere else", async () => {
		const ws = await cloned();
		const start = git(["rev-parse", "HEAD"], ws);
		const sha = commit(ws, "mine");
		git(["checkout", "-q", start], ws);

		await releaseWorktreesIn(ws, undefined, "keep-work");
		await unused();

		expect(existsSync(ws)).toBe(true);
		expect(git(["cat-file", "-t", sha], ws)).toBe("commit");
	});

	it.each([
		{ made: "this version", start: true, kept: true },
		{ made: "an earlier version, which had git keep no record", start: false, kept: false },
	])("a clean worktree with no record of where it stood, made by $made: kept is $kept", async ({ start, kept }) => {
		const ws = await cloned();
		rmSync(headLog(ws));
		if (!start) {
			const file = `${ws}.workspace.json`;
			const { start: _start, ...side } = JSON.parse(readFileSync(file, "utf8"));
			writeFileSync(file, JSON.stringify(side));
		}

		await releaseWorktreesIn(ws, undefined, "keep-work");

		expect(existsSync(ws)).toBe(kept);
	});
});
