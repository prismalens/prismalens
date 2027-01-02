// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Run workspaces under the user's settings (#925), on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type RunWorkspaceOverride,
	type RunWorkspaceSettings,
	type WorkspaceRemoval,
} from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	addRunWorktree,
	bindRun,
	keptWorkspaces,
	releaseWorktreesIn,
	removeKeptWorkspace,
	runWorktreeDir,
	settingsFor,
	setRunWorkspaceSource,
	sweepRunWorktrees,
	unbindRun,
} from "./run-worktree.js";
import { onThreadTerminal } from "./thread-scripts.js";

vi.setConfig({ testTimeout: 27_000 }); // slowest test 8744 ms; 3x, rounded up to the second, at least 5 s (#1154)

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const git = (args: string[], cwd: string) =>
	execFileSync("git", args, { cwd, env: GIT_ENV }).toString().trim();

let tmp: string;
let restoreHome: () => void;
let global: RunWorkspaceSettings;
let overrides: Map<string, RunWorkspaceOverride>;
let recorded: WorkspaceRemoval[];

function initRepo(name = "repo"): { dir: string; head: string } {
	const dir = join(tmp, name);
	git(["init", "-q", "-b", "main", dir], tmp);
	writeFileSync(join(dir, "a.txt"), "v1");
	writeFileSync(join(dir, ".gitignore"), "*.log\n.env\n");
	writeFileSync(join(dir, ".env"), "SECRET=1");
	git(["add", "a.txt", ".gitignore"], dir);
	git(
		["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "init"],
		dir,
	);
	return { dir, head: git(["rev-parse", "HEAD"], dir) };
}

/** A run of project `id-<project>` with one local repo, checked out under the settings. */
async function run(
	id: string,
	repo: { dir: string; head: string },
	project: string | null = "svc",
) {
	await bindRun(id, { projectId: project ? `id-${project}` : null });
	const dest = runWorktreeDir(id);
	const added = await addRunWorktree(repo.dir, dest, repo.head, id);
	return { dest, added };
}

async function end(id: string) {
	await releaseWorktreesIn(runWorktreeDir(id));
	unbindRun(id);
}

function sidecar(dir: string): Record<string, string> {
	return JSON.parse(readFileSync(`${dir}.workspace.json`, "utf8"));
}

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-ws-"));
	restoreHome = openTestHome(join(tmp, "app")).restore;
	// Most cases read Remove unless changed; the default has its own case.
	global = { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } };
	overrides = new Map();
	recorded = [];
	setRunWorkspaceSource({
		global: () => global,
		override: (id) => overrides.get(id),
		locations: () =>
			[...overrides.values()].flatMap((o) => (o.location ? [o.location] : [])),
		record: (r) => recorded.push(...r),
	});
});

afterEach(() => {
	setRunWorkspaceSource(null);
	restoreHome();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe("precedence", () => {
	it("takes a project's own field over the global one, field by field", () => {
		global = { ...global, method: "worktree", submodules: "recursive" };
		overrides.set("id-svc", { method: "clone" });
		const s = settingsFor("id-svc");
		expect(s.method).toBe("clone");
		expect(s.submodules).toBe("recursive");
		expect(settingsFor("id-other").method).toBe("worktree");
	});

	it("puts a run's workspace in its project's location, and finds it there after the run", async () => {
		const own = join(tmp, "svc-runs");
		overrides.set("id-svc", { location: own });
		const { dest } = await run("r1", initRepo());
		expect(dest).toBe(join(own, "pl-r1"));
		unbindRun("r1");
		expect(runWorktreeDir("r1")).toBe(join(own, "pl-r1"));
		await end("r1");
	});
});

describe("retention at run end", () => {
	it("by default keeps even a clean workspace until it is resolved", async () => {
		global = { ...DEFAULT_RUN_WORKSPACE_SETTINGS };
		const { dest } = await run("r1", initRepo());
		await end("r1");
		await sweepRunWorktrees({ isResolved: () => false });
		expect(existsSync(dest)).toBe(true);
		expect(recorded.at(-1)).toMatchObject({ removed: false, reason: "keep-until-resolved" });
	});

	it("remove-unless-changed removes a clean workspace, and keeps one with an ignored file the project does not have", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		await end("r1");
		expect(existsSync(dest)).toBe(false);
		expect(recorded.at(-1)).toMatchObject({ runId: "r1", removed: true, reason: "unchanged" });
		const second = await run("r2", repo);
		writeFileSync(join(second.dest, "debug.log"), "noise");
		await end("r2");
		expect(readFileSync(join(second.dest, "debug.log"), "utf8")).toBe("noise");
		expect(recorded.at(-1)).toMatchObject({ runId: "r2", removed: false, reason: "ignored-files" });
	});

	it("remove-unless-changed keeps an uncommitted edit, and lists it as kept", async () => {
		const { dest } = await run("r1", initRepo());
		writeFileSync(join(dest, "a.txt"), "edited");
		await end("r1");
		expect(existsSync(dest)).toBe(true);
		expect(recorded.at(-1)).toMatchObject({ removed: false, reason: "changed" });
		expect(keptWorkspaces("r1").map((w) => w.dir)).toEqual([dest]);
	});

	it("keep-days keeps it until the hourly sweep finds it expired", async () => {
		global = { ...global, retention: { kind: "keep-days", days: 2 } };
		const { dest } = await run("r1", initRepo());
		await end("r1");
		await sweepRunWorktrees();
		expect(existsSync(dest)).toBe(true);
		const side = sidecar(dest);
		const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
		writeFileSync(`${dest}.workspace.json`, JSON.stringify({ ...side, keptAt: old }));
		await sweepRunWorktrees();
		expect(existsSync(dest)).toBe(false);
		expect(recorded.at(-1)).toMatchObject({ removed: true, reason: "expired" });
	});

	it("keep-until-resolved keeps it until it is resolved", async () => {
		global = { ...global, retention: { kind: "keep-until-resolved" } };
		const { dest } = await run("r1", initRepo());
		await end("r1");
		await sweepRunWorktrees({ isResolved: () => false });
		expect(existsSync(dest)).toBe(true);
		await sweepRunWorktrees({ isResolved: (id) => id === "r1" });
		expect(existsSync(dest)).toBe(false);
		expect(recorded.at(-1)).toMatchObject({ reason: "resolved" });
	});
});

describe("guards", () => {
	it("the hourly sweep never touches a live run's workspace, even an unlisted one bound here", async () => {
		const { dest } = await run("r1", initRepo());
		await sweepRunWorktrees({ isLive: () => false });
		expect(existsSync(dest)).toBe(true);
		unbindRun("r1");
		await sweepRunWorktrees({ isLive: (id) => id === "r1" });
		expect(existsSync(dest)).toBe(true);
		await sweepRunWorktrees({ isLive: () => false });
		expect(existsSync(dest)).toBe(false);
	});

	it("the hourly sweep keeps a pending follow-up's kept workspace past its keep-days", async () => {
		global = { ...global, retention: { kind: "keep-days", days: 2 } };
		const { dest } = await run("r1", initRepo());
		await end("r1");
		const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
		writeFileSync(`${dest}.workspace.json`, JSON.stringify({ ...sidecar(dest), keptAt: old }));
		await sweepRunWorktrees({ isLive: (id) => id === "r1" });
		expect(existsSync(dest)).toBe(true);
		await sweepRunWorktrees({ isLive: () => false });
		expect(existsSync(dest)).toBe(false);
	});

	it("never removes a worktree PrismaLens did not make", async () => {
		const repo = initRepo();
		const root = join(tmp, "app", "worktrees");
		mkdirSync(root, { recursive: true });
		const theirs = join(root, "feature");
		git(["worktree", "add", "-q", "--detach", theirs, "HEAD"], repo.dir);
		await sweepRunWorktrees();
		expect(existsSync(theirs)).toBe(true);
	});
});

describe("no automatic cap (#925)", () => {
	it("never removes a kept workspace for count alone, past 10 for one project", async () => {
		global = { ...global, retention: { kind: "keep-days", days: 30 } };
		const repo = initRepo();
		const dests: string[] = [];
		for (let i = 0; i < 11; i++) {
			dests.push((await run(`r${i}`, repo)).dest);
			await end(`r${i}`);
		}
		await sweepRunWorktrees({ isLive: () => false });
		expect(dests.filter((d) => existsSync(d))).toHaveLength(11);
		expect(keptWorkspaces()).toHaveLength(11);
		expect(recorded.filter((r) => r.removed)).toEqual([]);
	});
});

describe("a run a restart interrupted (#981)", () => {
	/** The process died mid-run: the run's own end never released its workspace. */
	async function cutOff(id: string) {
		const { dest } = await run(id, initRepo());
		writeFileSync(join(dest, "a.txt"), "agent's edit");
		unbindRun(id);
		return dest;
	}

	it("its workspace survives the boot sweep and the hourly one until it is resumed", async () => {
		global = { ...global, retention: { kind: "always-remove" } };
		const dest = await cutOff("r1");
		await sweepRunWorktrees({ isInterrupted: (id) => id === "r1" });
		expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("agent's edit");
		await sweepRunWorktrees({ isLive: () => false, isInterrupted: (id) => id === "r1" });
		expect(existsSync(dest)).toBe(true);
		// Never resumed: no sweep takes work a cut-off turn left, whatever the rule.
		await sweepRunWorktrees({ isInterrupted: () => false });
		await sweepRunWorktrees({ isInterrupted: () => false });
		expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("agent's edit");
		expect(recorded.filter((r) => r.removed)).toEqual([]);
	});

	it("a sweep under always-remove still removes the clean folder a cut-off turn left", async () => {
		global = { ...global, retention: { kind: "always-remove" } };
		const { dest } = await run("r1", initRepo());
		unbindRun("r1");
		await sweepRunWorktrees();
		expect(existsSync(dest)).toBe(false);
		expect(recorded.at(-1)).toMatchObject({ runId: "r1", removed: true, reason: "always-remove" });
	});

	it("choosing Always remove later never takes a folder already kept for its changes", async () => {
		const { dest } = await run("r1", initRepo());
		writeFileSync(join(dest, "a.txt"), "agent's edit");
		await end("r1");
		global = { ...global, retention: { kind: "always-remove" } };
		await sweepRunWorktrees();
		expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("agent's edit");
	});

	it("a multi-repo run's folder survives the boot sweep too", async () => {
		global = { ...global, retention: { kind: "always-remove" } };
		const repo = initRepo();
		await bindRun("r2", { projectId: "id-svc" });
		const child = join(runWorktreeDir("r2"), "api");
		await addRunWorktree(repo.dir, child, repo.head, "r2");
		unbindRun("r2");
		await sweepRunWorktrees({ isInterrupted: (id) => id === "r2" });
		expect(existsSync(join(child, "a.txt"))).toBe(true);
	});
});

describe("method, branch and copy-in", () => {
	it("clones a local folder, copies ignored files in, and names the branch after the run", async () => {
		global = { ...global, method: "clone", copyIn: [".env"] };
		const { dest } = await run("r1", initRepo());
		expect(existsSync(join(dest, ".git", "HEAD"))).toBe(true);
		expect(readFileSync(join(dest, ".env"), "utf8")).toBe("SECRET=1");
		expect(git(["symbolic-ref", "--short", "HEAD"], dest)).toBe("pl/thread-r1");
		await end("r1");
		expect(existsSync(dest)).toBe(false);
	});

	it("returns the setup command's output for the run's log", async () => {
		global = {
			...global,
			setup: { posix: "echo set-up-ran && exit 3", windows: "echo set-up-ran && exit 3" },
		};
		const { added } = await run("r1", initRepo());
		expect(added.setup?.results.map((r) => [r.status, r.exitCode])).toEqual([["failed", 3]]);
		expect(added.setup?.results[0]?.output).toContain("set-up-ran");
		await end("r1");
	});
});

describe("a follow-up and the user's own Remove", () => {
	it("a follow-up takes a kept workspace up again, changes and all", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		writeFileSync(join(dest, "a.txt"), "agent's edit");
		await end("r1");
		const again = await addRunWorktree(repo.dir, dest, repo.head, "r1");
		expect(again.lock).toContain("prismalens run r1");
		expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("agent's edit");
		expect(sidecar(dest).keptAt).toBeUndefined();
		await end("r1");
		expect(existsSync(dest)).toBe(true);
	});

	it("a follow-up bound to no project drops the project an older sidecar named, so that policy never removes its edits (#1020)", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo, "shop");
		expect(sidecar(dest).project).toBe("id-shop");
		writeFileSync(join(dest, "a.txt"), "agent's edit");
		await end("r1");
		overrides.set("id-shop", { retention: { kind: "always-remove" } });
		await bindRun("r1", {});
		await addRunWorktree(repo.dir, dest, repo.head, "r1");
		expect(sidecar(dest).project).toBeUndefined();
		await end("r1");
		expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("agent's edit");
	});

	it("a turn that starts while Remove reads the settings waits for it, and gets a whole workspace", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		writeFileSync(join(dest, "a.txt"), "edited");
		await end("r1");
		let read = () => {};
		const reading = new Promise<void>((done) => (read = done));
		let reads = 0;
		setRunWorkspaceSource({
			global: () => global,
			override: () => undefined,
			locations: () => [],
			record: () => {},
			// Only Remove's own read waits; the turn's is answered at once.
			rootSettings: async () => {
				if (reads++ === 0) await reading;
				return new Map();
			},
		});
		const removal = removeKeptWorkspace(dest);
		await vi.waitFor(() => expect(reads).toBe(1));
		await bindRun("r1", {});
		const turn = addRunWorktree(repo.dir, dest, repo.head, "r1");
		// Long enough for a turn that does not wait to have taken the folder up.
		await new Promise((r) => setTimeout(r, 300));
		read();
		await turn;
		expect(await removal).toEqual({ removed: true, reason: "removed-by-user" });
		expect(git(["rev-parse", "HEAD"], dest)).toBe(repo.head);
		expect(git(["status", "--porcelain"], dest)).toBe("");
		await end("r1");
	});

	it("Remove takes a changed workspace away and says the user did it", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		writeFileSync(join(dest, "a.txt"), "edited");
		await end("r1");
		expect(await removeKeptWorkspace(dest)).toEqual({ removed: true, reason: "removed-by-user" });
		expect(existsSync(dest)).toBe(false);
		expect(git(["worktree", "list", "--porcelain"], repo.dir)).not.toContain(basename(dest));
		expect(keptWorkspaces("r1")).toEqual([]);
	});
});

describe("removing a kept workspace while its terminals run", () => {
	/** A real command running in `cwd`, registered as a terminal of thread `id`: a script's unless `isScript` is false. */
	async function terminal(id: string, cwd: string, isScript = true) {
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd, stdio: "ignore" });
		const exited = new Promise<void>((r) => child.once("exit", () => r()));
		await new Promise<void>((ok, no) => child.once("spawn", () => ok()).once("error", no));
		const stop = vi.fn(() => void child.kill());
		const release = onThreadTerminal(id, { script: isScript, stop });
		const done = async () => {
			release();
			child.kill();
			await exited;
		};
		return { stop, exited, done };
	}

	it("stops that thread's script and plain shell first and removes the folder, leaving another thread's running", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		writeFileSync(join(dest, "a.txt"), "edited");
		await end("r1");
		const other = await run("r2", repo);
		writeFileSync(join(other.dest, "a.txt"), "edited");
		await end("r2");
		const mine = await terminal("r1", dest);
		const shell = await terminal("r1", dest, false);
		const theirs = await terminal("r2", other.dest);
		try {
			expect(await removeKeptWorkspace(dest)).toEqual({ removed: true, reason: "removed-by-user" });

			expect(existsSync(dest)).toBe(false);
			expect([mine, shell, theirs].map((t) => t.stop.mock.calls.length)).toEqual([1, 1, 0]);
			await mine.exited;
			await shell.exited;
		} finally {
			await mine.done();
			await shell.done();
			await theirs.done();
		}
	});

	it("stops nothing while the workspace's run is live", async () => {
		const { dest } = await run("r1", initRepo());
		const mine = await terminal("r1", dest);
		try {
			expect(await removeKeptWorkspace(dest)).toEqual({ removed: false, reason: "live" });

			expect(mine.stop).not.toHaveBeenCalled();
			expect(existsSync(dest)).toBe(true);
		} finally {
			await mine.done();
			await end("r1");
		}
	});
});

function commitIn(dir: string): string {
	writeFileSync(join(dir, "a.txt"), "agent's commit");
	git(
		["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-am", "agent"],
		dir,
	);
	return git(["rev-parse", "HEAD"], dir);
}

/** A repo whose `main` is on a remote, so its starting commit counts as pushed. */
function initPushedRepo() {
	const repo = initRepo();
	const origin = join(tmp, "origin.git");
	git(["init", "-q", "--bare", origin], tmp);
	git(["remote", "add", "origin", origin], repo.dir);
	git(["push", "-q", "origin", "main"], repo.dir);
	return repo;
}

/** Each automatic rule that falls due after a run: ends the run, then makes the rule due and sweeps. */
const DUE = [
	{
		rule: "it is resolved",
		retention: { kind: "keep-until-resolved" },
		reason: "resolved",
		endAndSweep: async (_dest: string) => {
			await end("r1");
			await sweepRunWorktrees({ isResolved: (id) => id === "r1" });
		},
	},
	{
		rule: "its keep-days have expired",
		retention: { kind: "keep-days", days: 2 },
		reason: "expired",
		endAndSweep: async (dest: string) => {
			await end("r1");
			const keptAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
			writeFileSync(`${dest}.workspace.json`, JSON.stringify({ ...sidecar(dest), keptAt }));
			await sweepRunWorktrees();
		},
	},
] as const;

describe.each(DUE)("automatic cleanup when $rule", ({ retention, reason, endAndSweep }) => {
	beforeEach(() => {
		global = { ...global, retention };
	});

	it("keeps a workspace holding an uncommitted file", async () => {
		const { dest } = await run("r1", initRepo());
		writeFileSync(join(dest, "notes.txt"), "agent's notes");
		await endAndSweep(dest);
		expect(existsSync(join(dest, "notes.txt"))).toBe(true);
		expect(readFileSync(join(dest, "notes.txt"), "utf8")).toBe("agent's notes");
		expect(recorded.filter((r) => r.removed)).toEqual([]);
	});

	it("keeps a clean workspace whose detached commit exists nowhere else", async () => {
		const { dest } = await run("r1", initPushedRepo());
		const commit = commitIn(dest);
		expect(git(["status", "--porcelain"], dest)).toBe("");
		await endAndSweep(dest);
		expect(existsSync(join(dest, "a.txt"))).toBe(true);
		expect(git(["rev-parse", "HEAD"], dest)).toBe(commit);
		expect(recorded.filter((r) => r.removed)).toEqual([]);
	});

	it("still removes a clean workspace whose new commit was pushed", async () => {
		const { dest } = await run("r1", initPushedRepo());
		commitIn(dest);
		git(["push", "-q", "origin", "HEAD:refs/heads/fix"], dest);
		await endAndSweep(dest);
		expect(existsSync(dest)).toBe(false);
		expect(recorded.at(-1)).toMatchObject({ runId: "r1", removed: true, reason });
	});
});

describe.each(["worktree", "clone"] as const)("remove-unless-changed counts the commits made in a %s", (method) => {
	beforeEach(() => {
		global = { ...global, method };
	});

	it("keeps a clean one whose commit exists nowhere else", async () => {
		const { dest } = await run("r1", initRepo());
		const commit = commitIn(dest);
		await end("r1");
		expect(git(["rev-parse", "HEAD"], dest)).toBe(commit);
		expect(recorded.at(-1)).toMatchObject({ removed: false, reason: "unpushed" });
	});

	it("removes a clean one with no commit of its own", async () => {
		const { dest } = await run("r1", initRepo());
		await end("r1");
		expect(existsSync(dest)).toBe(false);
	});
});

it.each([
	["a commit on another branch", (dest: string) => {
		git(["checkout", "-q", "-b", "side"], dest);
		commitIn(dest);
		git(["checkout", "-q", "-"], dest);
	}],
	["a stash", (dest: string) => {
		writeFileSync(join(dest, "a.txt"), "stashed");
		git(["-c", "user.email=t@t.local", "-c", "user.name=T", "stash"], dest);
	}],
])("remove-unless-changed keeps a clone for %s", async (_what, leave) => {
	global = { ...global, method: "clone" };
	const { dest } = await run("r1", initRepo());
	leave(dest);
	expect(git(["status", "--porcelain"], dest)).toBe("");
	await end("r1");
	expect(existsSync(join(dest, "a.txt"))).toBe(true);
	expect(recorded.at(-1)).toMatchObject({ removed: false, reason: "unpushed" });
});

describe("the person's own Remove", () => {
	it("Remove takes away a workspace with a commit that exists nowhere else", async () => {
		global = { ...global, retention: { kind: "keep-until-resolved" } };
		const { dest } = await run("r1", initRepo());
		commitIn(dest);
		await end("r1");
		expect(await removeKeptWorkspace(dest)).toEqual({ removed: true, reason: "removed-by-user" });
		expect(existsSync(dest)).toBe(false);
	});
});

describe("a worktree's own branch", () => {
	const branches = (dir: string) => git(["for-each-ref", "--format=%(refname:short)", "refs/heads"], dir).split("\n");

	it("is named after the thread, goes with the worktree while nothing was committed to it, and stays once something was", async () => {
		setRunWorkspaceSource({
			global: () => global,
			override: () => undefined,
			locations: () => [],
			record: (r) => recorded.push(...r),
			titleOf: async (id) => (id === "r1" ? "Fix the login" : "Add a page"),
		});
		const repo = initRepo();
		git(["init", "-q", "--bare", "origin.git"], tmp);
		git(["remote", "add", "origin", join(tmp, "origin.git")], repo.dir);
		const one = await run("r1", repo);
		const two = await run("r2", repo);
		expect([one, two].map((w) => git(["symbolic-ref", "--short", "HEAD"], w.dest))).toEqual([
			"pl/fix-the-login-r1",
			"pl/add-a-page-r2",
		]);
		const commit = commitIn(two.dest);
		git(["push", "-q", "origin", "HEAD"], two.dest);

		await end("r1");
		await end("r2");

		expect([existsSync(one.dest), existsSync(two.dest)]).toEqual([false, false]);
		expect(branches(repo.dir)).toEqual(["main", "pl/add-a-page-r2"]);
		expect(git(["rev-parse", "pl/add-a-page-r2"], repo.dir)).toBe(commit);
		expect(recorded.map((r) => [r.runId, (r as { branch?: string | null }).branch])).toEqual([
			["r1", null],
			["r2", "pl/add-a-page-r2"],
		]);
	});

	it("stays while the person has it checked out, and so does their checkout", async () => {
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		git(["checkout", "-q", "--ignore-other-worktrees", "pl/thread-r1"], repo.dir);

		await end("r1");

		expect(existsSync(dest)).toBe(false);
		expect(git(["symbolic-ref", "--short", "HEAD"], repo.dir)).toBe("pl/thread-r1");
		expect(git(["rev-parse", "HEAD"], repo.dir)).toBe(repo.head);
	});

	it("is numbered where two worktrees of one thread are of one repository, and both go", async () => {
		const repo = initRepo();
		await bindRun("r1", {});
		const top = runWorktreeDir("r1");
		const dirs = [join(top, "a"), join(top, "b")];
		await Promise.all(dirs.map((dir) => addRunWorktree(repo.dir, dir, repo.head, "r1")));
		expect(dirs.map((dir) => git(["symbolic-ref", "--short", "HEAD"], dir)).sort()).toEqual([
			"pl/thread-r1",
			"pl/thread-r1-2",
		]);

		await end("r1");

		expect(existsSync(top)).toBe(false);
		expect(branches(repo.dir)).toEqual(["main"]);
	});

	it("goes too when the worktree's start fails", async () => {
		const repo = initRepo();
		global = { ...global, copyIn: ["../outside"] };
		await expect(run("r1", repo)).rejects.toThrow("inside the repo");
		unbindRun("r1");
		expect(branches(repo.dir)).toEqual(["main"]);
	});

	it("is not given to a worktree already there without one", async () => {
		const repo = initRepo();
		const dest = runWorktreeDir("r1");
		// No binding names a branch, as for a worktree an earlier version made.
		await addRunWorktree(repo.dir, dest, repo.head, "r1");
		await run("r1", repo);
		expect(git(["rev-parse", "--abbrev-ref", "HEAD"], dest)).toBe("HEAD");
		expect(branches(repo.dir)).toEqual(["main"]);
		await end("r1");
	});
});

describe("rebuilding a workspace that is gone", () => {
	it("leaves the run's named branch at the tip the run committed", async () => {
		global = { ...global, retention: { kind: "always-remove" } };
		const repo = initRepo();
		const { dest } = await run("r1", repo);
		const commit = commitIn(dest);
		await end("r1");
		expect(await removeKeptWorkspace(dest)).toEqual({ removed: true, reason: "removed-by-user" });
		expect(git(["rev-parse", "refs/heads/pl/thread-r1"], repo.dir)).toBe(commit);

		await run("r1", repo);

		expect(existsSync(join(dest, "a.txt"))).toBe(true);
		expect(git(["rev-parse", "refs/heads/pl/thread-r1"], repo.dir)).toBe(commit);
		await end("r1");
	});
});

describe("review round 1 (#925)", () => {
	it("a multi-repo run's folder stays while a clone in it has other worktrees hanging off it", async () => {
		const parent = join(tmp, "app", "worktrees", "pl-r9");
		const clone = join(parent, "api");
		mkdirSync(parent, { recursive: true });
		const repo = initRepo();
		git(["clone", "-q", repo.dir, clone], tmp);
		git(["worktree", "add", "-q", "--detach", join(tmp, "theirs"), "HEAD"], clone);
		await sweepRunWorktrees();
		expect(existsSync(join(clone, ".git"))).toBe(true);
	});

	it("a follow-up keeps its recorded folder in a location the settings no longer name", async () => {
		const old = join(tmp, "old-runs");
		global = { ...global, location: old };
		const { dest } = await run("r1", initRepo());
		await end("r1");
		global = { ...global, location: join(tmp, "new-runs") };
		overrides.set("id-past", { location: old });
		const bound = await bindRun("r1", { recorded: dest });
		expect(bound.root).toBe(old);
		unbindRun("r1");
	});

	it("lists a workspace a guard kept, not only those with a kept clock", async () => {
		global = { ...global, method: "clone", retention: { kind: "always-remove" } };
		const { dest } = await run("r1", initRepo());
		// A worktree of the clone itself: removing the clone would break it.
		git(["worktree", "add", "-q", "--detach", join(tmp, "hang"), "HEAD"], dest);
		await end("r1");
		expect(existsSync(dest)).toBe(true);
		expect(keptWorkspaces("r1")).toEqual([]);
		expect(keptWorkspaces("r1", true).map((w) => w.dir)).toEqual([dest]);
	});
});

describe("Codex pass (#925)", () => {
	it("never follows a linked multi-repo run folder into its target", async () => {
		const target = join(tmp, "moved");
		const repo = initRepo();
		await bindRun("r9", { projectId: "id-svc" });
		await addRunWorktree(repo.dir, join(target, "api"), repo.head, "r9");
		unbindRun("r9");
		const link = join(tmp, "app", "worktrees", "pl-r9");
		mkdirSync(join(tmp, "app", "worktrees"), { recursive: true });
		symlinkSync(target, link, "junction");
		await releaseWorktreesIn(link);
		expect(existsSync(join(target, "api", "a.txt"))).toBe(true);
	});

	it("an earlier version's plain clone stays while it holds changes, a commit, or a commit a reset left behind", async () => {
		const repo = initRepo();
		const clone = join(tmp, "runs", "r5", "repo");
		git(["clone", "-q", repo.dir, clone], tmp);
		writeFileSync(join(clone, "a.txt"), "edited");
		await releaseWorktreesIn(clone);
		expect(readFileSync(join(clone, "a.txt"), "utf8")).toBe("edited");
		git(["checkout", "--", "a.txt"], clone);
		commitIn(clone);
		await releaseWorktreesIn(clone);
		expect(readFileSync(join(clone, "a.txt"), "utf8")).toBe("agent's commit");
		const dropped = git(["rev-parse", "HEAD"], clone);
		git(["reset", "-q", "--hard", "HEAD~1"], clone);
		await releaseWorktreesIn(clone);
		expect(git(["cat-file", "-t", dropped], clone)).toBe("commit");
	});

	it("an earlier version's plain clone goes once its edits are undone", async () => {
		const repo = initRepo();
		const clone = join(tmp, "runs", "r5", "repo");
		git(["clone", "-q", repo.dir, clone], tmp);
		writeFileSync(join(clone, "a.txt"), "edited");
		await releaseWorktreesIn(clone);
		expect(readFileSync(join(clone, "a.txt"), "utf8")).toBe("edited");
		git(["checkout", "--", "a.txt"], clone);
		await releaseWorktreesIn(clone);
		expect(existsSync(clone)).toBe(false);
	});

	it.each([
		["in use again since the sweep reached it stays", 1, true],
		["not in use goes", Number.POSITIVE_INFINITY, false],
	])("an earlier version's clean clone whose run is %s", async (_, asksBefore, kept) => {
		const repo = initRepo();
		const clone = join(tmp, "app", "worktrees", "pl-r5", "repo");
		git(["clone", "-q", repo.dir, clone], tmp);
		let asked = 0;
		await sweepRunWorktrees({ isLive: () => asked++ >= asksBefore });
		expect(existsSync(clone)).toBe(kept);
	});
});

describe("review round 3 (#925)", () => {
	/** A multi-repo run folder holding PrismaLens's own checkout and a worktree the user added by hand. */
	async function runFolderWithForeign() {
		global = { ...global, retention: { kind: "always-remove" } };
		const repo = initRepo();
		const folder = join(tmp, "app", "worktrees", "pl-r11");
		await bindRun("r11", { projectId: "id-svc" });
		await addRunWorktree(repo.dir, join(folder, "api"), repo.head, "r11");
		unbindRun("r11");
		const foreign = join(folder, "personal");
		git(["worktree", "add", "--detach", foreign, repo.head], repo.dir);
		return { folder, foreign, ours: join(folder, "api") };
	}

	it("run-end cleanup removes its own checkout and leaves a worktree someone else added in the run folder", async () => {
		const { folder, foreign, ours } = await runFolderWithForeign();
		await releaseWorktreesIn(folder);
		expect(existsSync(ours)).toBe(false);
		expect(existsSync(join(foreign, "a.txt"))).toBe(true);
	});

	it("a sweep leaves a worktree someone else added in the run folder", async () => {
		const { foreign, ours } = await runFolderWithForeign();
		await sweepRunWorktrees();
		expect(existsSync(ours)).toBe(false);
		expect(existsSync(join(foreign, "a.txt"))).toBe(true);
	});
});

describe("review round 2 (#925)", () => {
	it("a multi-repo run's folder stays at run end and in a sweep while a clone in it holds a set-up checkout", async () => {
		const parent = join(tmp, "app", "worktrees", "pl-r8");
		const clone = join(parent, "api");
		mkdirSync(parent, { recursive: true });
		const repo = initRepo();
		git(["clone", "-q", repo.dir, clone], tmp);
		git(["clone", "-q", repo.dir, join(clone, "vendor", "inner")], tmp);
		await releaseWorktreesIn(parent);
		await sweepRunWorktrees();
		expect(existsSync(join(clone, "vendor", "inner", ".git"))).toBe(true);
	});

	it("lists a kept workspace reached through a link", async () => {
		global = { ...global, retention: { kind: "keep-days", days: 3 } };
		const { dest } = await run("r1", initRepo());
		await end("r1");
		const link = join(tmp, "app", "worktrees", "pl-r7");
		symlinkSync(dest, link, "junction");
		writeFileSync(`${link}.workspace.json`, readFileSync(`${dest}.workspace.json`));
		expect(keptWorkspaces("r7", true).map((w) => w.dir)).toEqual([link]);
	});
});
