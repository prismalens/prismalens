// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Every path that removes a thread's worktree by itself, against everything a worktree may hold, on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DEFAULT_RUN_WORKSPACE_SETTINGS, type RunWorkspaceSettings } from "@prismalens/wire";
import {
	addRunWorktree,
	bindRun,
	cleanOrphanWorktrees,
	releaseWorktree,
	releaseWorktreesIn,
	runWorktreeDir,
	setRunWorkspaceSource,
	unbindRun,
} from "../../agents/harness/run-worktree.js";
import { releaseSettledWorkspace, settleRun, sweepRunWorkspaces, writeHandoffTranscript } from "./thread-run.js";

vi.setConfig({ testTimeout: 90_000 });

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] })
		.toString()
		.trim();

const put = (dir: string, file: string, content: string) => {
	mkdirSync(join(dir, file, ".."), { recursive: true });
	writeFileSync(join(dir, file), content);
};
const commit = (dir: string, file: string) => {
	put(dir, file, "mine\n");
	git(dir, "add", file);
	// Named after its worktree: the same commit in two of them would be one commit, pushed or not.
	git(dir, "commit", "-q", "-m", `${file} in ${basename(dir)}`);
};

/** What PrismaLens leaves in a worktree when the thread goes to another agent. */
const handOver = (dir: string) => {
	const ws = { layout: "single" as const, cwd: dir, repos: [] };
	writeHandoffTranscript(ws, "the transcript");
};

/** What is done in a worktree, and the reason it is then kept for; null is nothing to lose. */
const WORK: Record<string, { does: (dir: string) => void; keeps: string | null }> = {
	edit: { does: (d) => put(d, "a.txt", "mine\n"), keeps: "1 uncommitted file" },
	untracked: { does: (d) => put(d, "notes/plan.md", "mine\n"), keeps: "1 uncommitted file" },
	unpushed: { does: (d) => commit(d, "b.txt"), keeps: "1 commit not pushed" },
	"on-a-branch": {
		does: (d) => {
			git(d, "switch", "-q", "-c", "feature");
			commit(d, "b.txt");
		},
		keeps: "1 commit not pushed",
	},
	"changed-env": { does: (d) => put(d, ".env", "KEY=mine\n"), keeps: ".env differs from the project's own" },
	"new-env": { does: (d) => put(d, ".env.local", "KEY=mine\n"), keeps: ".env.local differs from the project's own" },
	"hidden-edit": {
		does: (d) => {
			git(d, "update-index", "--skip-worktree", "a.txt");
			put(d, "a.txt", "mine\n");
		},
		keeps: "git is told to skip a.txt",
	},
	shared: { does: () => {}, keeps: "in-use" },
	"note-in-handoff": {
		does: (d) => {
			handOver(d);
			put(d, ".prismalens-handoff/mine.md", "mine\n");
		},
		keeps: ".prismalens-handoff/.gitignore differs from the project's own",
	},
	nothing: { does: () => {}, keeps: null },
	"handed-over": { does: (d) => handOver(d), keeps: null },
	pushed: {
		does: (d) => {
			commit(d, "b.txt");
			git(d, "push", "-q", "origin", "HEAD:refs/heads/pushed");
		},
		keeps: null,
	},
	"made-again": {
		does: (d) => {
			put(d, ".env", "KEY=project\n");
			put(d, "node_modules/left-pad/index.js", "installed\n");
			put(d, "dist/app.js", "built\n");
		},
		keeps: null,
	},
};

let dir: string;
let repo: string;
let restoreHome: () => void;
let settings: RunWorkspaceSettings;
const recorded = new Map<string, { removed: boolean; why: string }>();

beforeEach(() => {
	dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-removal-")));
	restoreHome = openTestHome(join(dir, "app")).restore;
	repo = join(dir, "repo");
	git(dir, "init", "-q", "-b", "main", repo);
	git(repo, "config", "core.autocrlf", "false");
	put(repo, "a.txt", "v1\n");
	put(repo, ".gitignore", ".env*\nnode_modules/\ndist/\n");
	put(repo, ".env", "KEY=project\n");
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	git(dir, "init", "-q", "--bare", "origin.git");
	git(repo, "remote", "add", "origin", join(dir, "origin.git"));
	git(repo, "push", "-q", "origin", "main");
	settings = DEFAULT_RUN_WORKSPACE_SETTINGS;
	recorded.clear();
	setRunWorkspaceSource({
		global: () => settings,
		override: () => undefined,
		locations: () => [],
		record: (all) => {
			for (const r of all) recorded.set(r.runId ?? "", { removed: r.removed, why: r.detail ?? r.reason });
		},
		usedByOther: async (runId) => runId === "shared",
	});
});
afterEach(() => {
	setRunWorkspaceSource(null);
	restoreHome();
	rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const rule = (retention: RunWorkspaceSettings["retention"]) => {
	settings = { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention };
};
const all = Object.keys(WORK);
const end = async (id: string) => {
	await settleRun({ releaseLease: async () => {} }, id, false);
};

/** A worktree of each kind, its turn still bound. */
async function worked(): Promise<void> {
	for (const id of all) {
		await bindRun(id, {});
		await addRunWorktree(repo, runWorktreeDir(id), git(repo, "rev-parse", "HEAD"), id);
		WORK[id]?.does(runWorktreeDir(id));
	}
}

/** Ends every turn under a rule that keeps, then dates what it kept. */
async function keptSince(days: number) {
	for (const id of all) {
		await end(id);
		const file = `${runWorktreeDir(id)}.workspace.json`;
		const side = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify({ ...side, keptAt: new Date(Date.now() - days * 86_400_000).toISOString() }));
	}
}

/** A path no one is waiting on logs what it kept, and records only what it removed; for a deleted thread, nothing. */
const PATHS: { path: string; remove: () => Promise<unknown>; says?: "removed" | "nothing" }[] = [
	{
		path: "a turn's end under Remove unless changed",
		remove: async () => {
			rule({ kind: "remove-unless-changed" });
			for (const id of all) await end(id);
		},
	},
	{
		path: "a turn's end under Always remove",
		remove: async () => {
			rule({ kind: "always-remove" });
			for (const id of all) await end(id);
		},
	},
	{
		path: "settling the thread",
		remove: async () => {
			rule({ kind: "keep-until-resolved" });
			for (const id of all) await end(id);
			rule({ kind: "always-remove" });
			for (const id of all) await releaseSettledWorkspace(id);
		},
	},
	{
		path: "the sweep after a crash",
		says: "removed",
		remove: async () => {
			rule({ kind: "always-remove" });
			for (const id of all) unbindRun(id);
			await sweepRunWorkspaces();
		},
	},
	{
		path: "the sweep once the days to keep it have passed",
		says: "removed",
		remove: async () => {
			rule({ kind: "keep-days", days: 2 });
			await keptSince(3);
			recorded.clear();
			await sweepRunWorkspaces();
		},
	},
	{
		path: "a start that failed",
		says: "removed",
		remove: async () => {
			rule({ kind: "keep-until-resolved" });
			for (const id of all) await releaseWorktree(runWorktreeDir(id), undefined, "if-clean");
			for (const id of all) unbindRun(id);
		},
	},
	{
		path: "the cleaning of worktrees whose thread was deleted",
		says: "nothing",
		remove: async () => {
			rule({ kind: "keep-until-resolved" });
			for (const id of all) await end(id);
			recorded.clear();
			const now = Date.now();
			const old = new Date(now - 25 * 3_600_000);
			for (const id of all) utimesSync(runWorktreeDir(id), old, old);
			await cleanOrphanWorktrees([join(runWorktreeDir("x"), "..")], async () => true, now);
		},
	},
];

describe("a worktree that holds work outlives every removal", () => {
	it.each(PATHS)("$path", async ({ remove, says }) => {
		await worked();

		await remove();

		expect(Object.fromEntries(all.map((id) => [id, existsSync(join(runWorktreeDir(id), "a.txt"))]))).toEqual(
			Object.fromEntries(all.map((id) => [id, WORK[id]?.keeps !== null])),
		);
		expect({
			edit: readFileSync(join(runWorktreeDir("edit"), "a.txt"), "utf8"),
			untracked: readFileSync(join(runWorktreeDir("untracked"), "notes/plan.md"), "utf8"),
			env: readFileSync(join(runWorktreeDir("changed-env"), ".env"), "utf8"),
			commit: git(runWorktreeDir("unpushed"), "log", "-1", "--format=%s"),
		}).toEqual({ edit: "mine\n", untracked: "mine\n", env: "KEY=mine\n", commit: "b.txt in pl-unpushed" });
		if (says) {
			const removed = says === "nothing" ? [] : all.filter((id) => WORK[id]?.keeps === null);
			expect([...recorded].map(([id, r]) => [id, r.removed]).sort()).toEqual(removed.sort().map((id) => [id, true]));
			return;
		}
		expect(Object.fromEntries(all.map((id) => [id, recorded.get(id)?.removed ? null : recorded.get(id)?.why]))).toEqual(
			Object.fromEntries(all.map((id) => [id, WORK[id]?.keeps])),
		);
	});

	it("leaves a worktree the person made inside a thread's folder", async () => {
		rule({ kind: "always-remove" });
		const top = runWorktreeDir("beside");
		const theirs = join(top, "theirs");
		mkdirSync(top, { recursive: true });
		git(repo, "worktree", "add", "-q", "--detach", theirs);

		await releaseWorktreesIn(top);
		await releaseSettledWorkspace("beside");
		await sweepRunWorkspaces();

		expect(git(theirs, "status", "--porcelain")).toBe("");
	});
});
