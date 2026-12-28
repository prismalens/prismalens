// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createWorkspace,
	unblockedBranch,
	gitEnv,
	lostWorktree,
	releaseWorkspace,
	removeOrphanWorktree,
	resolveWorkspacePolicy,
	resumeWorkspace,
	setupTrouble,
	runHook,
	sweepWorkspaces,
	type WorkspaceOwner,
	type RemovalRecord,
	type WorkspacePolicy,
} from "./index.js";
import { runHooks } from "./hooks.js";

const GIT_ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
};
const sh = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

/** A node one-liner, so the same hook runs under sh and cmd.exe. */
const nodeCmd = (code: string) => `"${process.execPath}" -e "${code}"`;
const both = (cmd: string) => ({ posix: cmd, windows: cmd });

const POLICY: WorkspacePolicy = {
	method: "worktree",
	retention: { kind: "remove-unless-changed" },
};

let root: string;
let repo: string;
let commit: string;
let owner: WorkspaceOwner;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "ah-ws-")));
	repo = join(root, "repo");
	mkdirSync(repo);
	sh(repo, "init", "-q", "-b", "main");
	sh(repo, "config", "core.autocrlf", "false");
	writeFileSync(join(repo, "a.txt"), "a\n");
	writeFileSync(join(repo, ".gitignore"), ".env\nbuild/\n");
	writeFileSync(join(repo, ".env"), "SECRET=1\n");
	sh(repo, "add", ".");
	sh(repo, "commit", "-q", "-m", "one");
	commit = sh(repo, "rev-parse", "HEAD");
	owner = { parentDir: join(root, "ws"), prefix: "pl-", lockPrefix: "prismalens run " };
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const create = (id: string, policy: WorkspacePolicy = POLICY, project = "p1") =>
	createWorkspace({ ...owner, id, project, policy, source: { kind: "local", repo, commit } });

describe("createWorkspace", () => {
	it("falls back only when a proper branch prefix exists", async () => {
		expect(await unblockedBranch("pl/fix-abc", async (ref) => ref === "refs/heads/pl")).toBe("pl-fix-abc");
		expect(await unblockedBranch("pl/fix-abc", async () => false)).toBe("pl/fix-abc");
	});

	it("creates a named worktree branch when pl already exists", async () => {
		sh(repo, "branch", "pl");
		const ws = await create("blocked", { ...POLICY, branch: { kind: "named", name: "pl/fix-abc" } });
		expect(sh(ws.dir, "branch", "--show-current")).toBe("pl-fix-abc");
	});
	it("adds and releases of one repository's worktrees running at once all succeed (#918)", async () => {
		const old = ["o1", "o2", "o3", "o4"];
		for (const id of old) await create(id);
		const fresh = ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"];
		const results = await Promise.allSettled([
			...fresh.map((id) => create(id)),
			...old.map((id) => releaseWorkspace({ ...owner, id, policy: POLICY })),
		]);
		expect(results.map((r) => r.status)).toEqual(Array(12).fill("fulfilled"));
		const listed = sh(repo, "worktree", "list", "--porcelain")
			.split("\n")
			.filter((l) => l.startsWith("worktree "))
			.map((l) => l.slice("worktree ".length).split("/").pop() ?? "")
			.filter((name) => name.startsWith("pl-"))
			.map((name) => name.slice("pl-".length))
			.sort();
		expect(listed).toEqual(fresh);
	}, 120_000);

	it("adds a detached, locked worktree at the exact commit", async () => {
		const ws = await create("r1");
		expect(ws.dir).toBe(join(owner.parentDir, "pl-r1"));
		expect(readFileSync(join(ws.dir, "a.txt"), "utf8")).toBe("a\n");
		expect(sh(ws.dir, "rev-parse", "HEAD")).toBe(commit);
		expect(sh(ws.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
		const list = sh(repo, "worktree", "list", "--porcelain");
		expect(list).toContain("locked prismalens run r1");
	}, 60_000);

	it("a lowercase git_dir or git_work_tree in the env never sends worktree add or reset elsewhere (#1020)", async () => {
		const outside = mkdtempSync(join(tmpdir(), "pl-ah-outside-"));
		sh(outside, "init", "-q");
		const env = {
			...process.env,
			git_dir: join(outside, ".git"),
			Git_Work_Tree: outside,
			git_index_file: join(outside, ".git", "index"),
		};
		const clean = gitEnv(env);
		expect(Object.keys(clean).filter((k) => /^git_/i.test(k) && k !== k.toUpperCase())).toEqual([]);
		const ws = await createWorkspace({ ...owner, id: "r-lower", project: "p1", policy: POLICY, source: { kind: "local", repo, commit }, env });
		expect(sh(ws.dir, "rev-parse", "HEAD")).toBe(commit);
		expect(existsSync(join(outside, ".git", "worktrees"))).toBe(false);
		expect(existsSync(join(outside, ".git", "index"))).toBe(false);
		rmSync(outside, { recursive: true, force: true });
	}, 60_000);

	it("clones, copies named ignored files in, and checks out a named branch", async () => {
		const ws = await create("r2", {
			...POLICY,
			method: "clone",
			copyIn: [".env", "missing.txt"],
			branch: { kind: "named", name: "prismalens/inc-1-r2" },
		});
		expect(ws.method).toBe("clone");
		expect(ws.copied).toEqual([".env"]);
		expect(readFileSync(join(ws.dir, ".env"), "utf8")).toBe("SECRET=1\n");
		expect(sh(ws.dir, "symbolic-ref", "--short", "HEAD")).toBe("prismalens/inc-1-r2");
		await expect(create("r3", { ...POLICY, copyIn: ["../outside"] })).rejects.toThrow(/inside the repo/);
		await expect(create("r3", { ...POLICY, copyIn: ["."] })).rejects.toThrow(/inside the repo/);
		await expect(create("r3", { ...POLICY, copyIn: [".git/hooks"] })).rejects.toThrow(/inside the repo/);
	}, 60_000);

	it("refuses a copy-in that leaves the repo through a symlinked directory", async (ctx) => {
		const elsewhere = join(root, "elsewhere");
		mkdirSync(elsewhere);
		writeFileSync(join(elsewhere, "x"), "outside");
		try {
			symlinkSync(elsewhere, join(repo, "link"), "junction");
		} catch (cause) {
			ctx.skip(`symlinks need a privilege this machine lacks: ${cause}`);
			return;
		}
		await expect(create("r7", { ...POLICY, copyIn: ["link/x"] })).rejects.toThrow(/inside the repo/);
	}, 60_000);

	it("fetches exact head and base SHAs at depth 1 and never writes the credential to .git/config", async () => {
		writeFileSync(join(repo, "b.txt"), "b\n");
		sh(repo, "add", ".");
		sh(repo, "commit", "-q", "-m", "two");
		const head = sh(repo, "rev-parse", "HEAD");
		const ws = await createWorkspace({
			...owner,
			id: "r4",
			policy: POLICY,
			source: {
				kind: "remote",
				url: pathToFileURL(repo).href,
				head,
				base: commit,
				credential: { header: "Authorization: Basic c2VjcmV0LXRva2Vu", scope: "https://github.com" },
			},
		});
		expect(ws.method).toBe("clone");
		expect(sh(ws.dir, "rev-parse", "HEAD")).toBe(head);
		expect(sh(ws.dir, "show", `${commit}:a.txt`)).toBe("a");
		expect(sh(ws.dir, "diff", "--name-only", commit, head)).toBe("b.txt");
		const config = readFileSync(join(ws.dir, ".git", "config"), "utf8");
		expect(config).not.toContain("c2VjcmV0LXRva2Vu");
		expect(config).not.toContain("extraheader");
		expect(existsSync(join(ws.dir, ".git", "shallow"))).toBe(true);
	}, 60_000);

	it("cancels a setup after its silence window, with its output kept", async () => {
		const silent = await createWorkspace({
			...owner,
			id: "r6",
			policy: { ...POLICY, setup: both(nodeCmd("console.log('hello');setTimeout(()=>{},20000)")) },
			source: { kind: "local", repo, commit },
			setupSilenceMs: 1_500,
		});
		expect(silent.setup?.results.map((r) => r.status)).toEqual(["silent"]);
		expect(silent.setup?.results[0]?.output).toContain("hello");
	}, 60_000);

	it("stops a setup when the caller aborts, and removes the workspace", async () => {
		const ctl = new AbortController();
		const run = createWorkspace({
			...owner,
			id: "r8",
			policy: { ...POLICY, setup: both(nodeCmd("console.log('go');setTimeout(()=>{},20000)")) },
			source: { kind: "local", repo, commit },
			signal: ctl.signal,
			onOutput: () => ctl.abort(),
		});
		await expect(run).rejects.toThrow();
		expect(existsSync(join(owner.parentDir, "pl-r8"))).toBe(false);
	}, 60_000);
});

describe("hooks", () => {
	it("cuts a teardown off at its cap even while it talks", async () => {
		const started = Date.now();
		const r = await runHook(nodeCmd("setInterval(()=>console.log('x'),100)"), {
			cwd: root,
			env: process.env as Record<string, string>,
			capMs: 1_500,
		});
		expect(r.status).toBe("capped");
		expect(Date.now() - started).toBeLessThan(10_000);
	}, 30_000);

	describe("with a process that still holds the hook's stdout", () => {
		let pending: Promise<unknown> | undefined;
		const pidFile = () => join(root, "bg.pid");
		const beats = () => (existsSync(join(root, "bg.beats")) ? readFileSync(join(root, "bg.beats"), "utf8").length : 0);
		const alive = (pid: number) => {
			try {
				return process.kill(pid, 0);
			} catch {
				return false;
			}
		};
		const readPid = () => vi.waitFor(() => {
			const pid = Number(readFileSync(pidFile(), "utf8"));
			if (!pid) throw new Error("no pid yet");
			return pid;
		}, 5_000);
		const gone = (pid: number) => vi.waitFor(() => {
			if (alive(pid)) throw new Error(`process ${pid} is still alive`);
		}, 5_000);
		const within = <T>(run: Promise<T>, ms: number) => {
			pending = run;
			return Promise.race([run, new Promise<"still pending">((r) => setTimeout(r, ms, "still pending"))]);
		};
		/** Records its pid, counts the writes to stdout that succeed (a broken pipe ends it), exits after 60 s. */
		const script = () => {
			const file = join(root, "bg.mjs");
			writeFileSync(file, [
				'import { appendFileSync, writeFileSync } from "node:fs";',
				'const at = (name) => new URL(name, import.meta.url);',
				'writeFileSync(at("bg.pid"), String(process.pid));',
				'setInterval(() => process.stdout.write("tick\\n", (e) => e || appendFileSync(at("bg.beats"), ".")), 100);',
				"setTimeout(() => process.exit(0), 60_000);",
			].join("\n"));
			return `"${process.execPath}" "${file}"`;
		};
		const leftBehind = () =>
			process.platform === "win32" ? `start /b "" ${script()} & echo started` : `${script()} & echo started`;
		const env = process.env as Record<string, string>;

		afterEach(async () => {
			const pid = await readPid().catch(() => 0);
			if (pid && alive(pid)) process.kill(pid, "SIGKILL");
			if (pid) await gone(pid);
			await within(Promise.resolve(pending).catch(() => {}), 10_000);
			pending = undefined;
		}, 30_000);

		it("settles ok once the shell exits, and leaves the background process running and able to write", async () => {
			const result = await within(runHook(leftBehind(), { cwd: root, env }), 5_000);
			expect(result).toMatchObject({ status: "ok", exitCode: 0, output: expect.stringContaining("started") });
			const pid = await readPid();
			const before = beats();
			await new Promise((r) => setTimeout(r, 1_000));
			expect(beats()).toBeGreaterThan(before);
			expect(alive(pid)).toBe(true);
		}, 30_000);

		it("an abort while the shell is still running settles aborted and kills the child", async () => {
			const ctl = new AbortController();
			const command = `${script()} ${process.platform === "win32" ? "&" : ";"} echo done`;
			const run = within(runHook(command, { cwd: root, env, signal: ctl.signal, onOutput: () => ctl.abort() }), 10_000);
			expect(await run).toMatchObject({ status: "aborted" });
			await expect(gone(await readPid())).resolves.toBeUndefined();
		}, 30_000);

		it("createWorkspace reports a setup ok when it leaves a background process running", async () => {
			const made = await within(
				createWorkspace({ ...owner, id: "bg", project: "p1", policy: { ...POLICY, setup: both(leftBehind()) }, source: { kind: "local", repo, commit } }),
				15_000,
			);
			expect(made.setup?.results.map((r) => r.status)).toEqual(["ok"]);
			const pid = await readPid();
			const before = beats();
			await vi.waitFor(() => expect(beats()).toBeGreaterThan(before), 5_000);
			expect(alive(pid)).toBe(true);
		}, 30_000);
	});
});

describe("releaseWorkspace retention", () => {
	it("remove-unless-changed removes a clean workspace, and ignored files do not count", async () => {
		const ws = await create("c1");
		writeFileSync(join(ws.dir, ".env"), "ignored\n");
		const [rec] = await releaseWorkspace({ ...owner, id: "c1", policy: POLICY });
		expect(rec).toMatchObject({ removed: true, reason: "unchanged", project: "p1" });
		expect(existsSync(ws.dir)).toBe(false);
		expect(sh(repo, "worktree", "list")).not.toContain("pl-c1");
	}, 60_000);

	it("remove-unless-changed keeps an untracked file and an uncommitted edit", async () => {
		const a = await create("c2");
		writeFileSync(join(a.dir, "new.txt"), "x");
		const b = await create("c3");
		writeFileSync(join(b.dir, "a.txt"), "edited");
		expect((await releaseWorkspace({ ...owner, id: "c2", policy: POLICY }))[0]).toMatchObject({
			removed: false,
			reason: "changed",
		});
		expect((await releaseWorkspace({ ...owner, id: "c3", policy: POLICY }))[0]).toMatchObject({
			removed: false,
			reason: "changed",
		});
		expect(existsSync(a.dir) && existsSync(b.dir)).toBe(true);
	}, 60_000);

	it("always-remove removes a changed workspace", async () => {
		const ws = await create("c4", { ...POLICY, retention: { kind: "always-remove" } });
		writeFileSync(join(ws.dir, "new.txt"), "x");
		const [rec] = await releaseWorkspace({ ...owner, id: "c4", policy: { ...POLICY, retention: { kind: "always-remove" } } });
		expect(rec).toMatchObject({ removed: true, reason: "always-remove" });
	}, 60_000);

	it("keep-days keeps until the sweep finds it expired", async () => {
		const policy: WorkspacePolicy = { ...POLICY, retention: { kind: "keep-days", days: 2 } };
		const ws = await create("c5", policy);
		expect((await releaseWorkspace({ ...owner, id: "c5", policy }))[0]).toMatchObject({ removed: false, reason: "keep-days" });
		const soon = await sweepWorkspaces({ ...owner, policy, isLive: () => false, now: new Date(Date.now() + 86_400_000) });
		expect(soon[0]).toMatchObject({ removed: false, reason: "keep-days" });
		const later = await sweepWorkspaces({ ...owner, policy, isLive: () => false, now: new Date(Date.now() + 3 * 86_400_000) });
		expect(later[0]).toMatchObject({ removed: true, reason: "expired" });
		expect(existsSync(ws.dir)).toBe(false);
	}, 60_000);

	it("keep-days keeps a commit made only on its own branch, whatever the branch prefix", async () => {
		const policy: WorkspacePolicy = { ...POLICY, retention: { kind: "keep-days", days: 2 } };
		const named = (name: string): WorkspacePolicy => ({ ...policy, branch: { kind: "named", name } });
		const made = [await create("k1", named("team/fix-k1")), await create("k2", named("pl/fix-k2"))];
		// Distinct messages: two empty commits made in the same second would be the same commit.
		for (const ws of made) sh(ws.dir, "commit", "-q", "--allow-empty", "-m", `work in ${ws.dir}`);
		await releaseWorkspace({ ...owner, id: "k1", policy });
		await releaseWorkspace({ ...owner, id: "k2", policy });
		const recs = await sweepWorkspaces({ ...owner, policy, isLive: () => false, now: new Date(Date.now() + 3 * 86_400_000) });
		expect(recs.map((r) => [r.id, r.removed]).sort()).toEqual([
			["k1", false],
			["k2", false],
		]);
	}, 60_000);

	it("keep-until-resolved keeps until it is resolved", async () => {
		const policy: WorkspacePolicy = { ...POLICY, retention: { kind: "keep-until-resolved" } };
		await create("c6", policy);
		await releaseWorkspace({ ...owner, id: "c6", policy });
		const open = await sweepWorkspaces({ ...owner, policy, isLive: () => false, isResolved: () => false });
		expect(open[0]).toMatchObject({ removed: false, reason: "keep-until-resolved" });
		const done = await sweepWorkspaces({ ...owner, policy, isLive: () => false, isResolved: () => true });
		expect(done[0]).toMatchObject({ removed: true, reason: "resolved" });
	}, 60_000);

	it("removes the oldest kept workspaces beyond the per-project cap", async () => {
		const policy: WorkspacePolicy = { ...POLICY, method: "clone", retention: { kind: "keep-until-resolved" }, keptPerProject: 2 };
		for (const id of ["k1", "k2", "k3"]) {
			await create(id, policy);
			await releaseWorkspace({ ...owner, id, policy });
			await new Promise((r) => setTimeout(r, 20));
		}
		await create("other", policy, "p2");
		const recs = await releaseWorkspace({ ...owner, id: "other", policy });
		expect(recs).toHaveLength(1);
		expect(existsSync(join(owner.parentDir, "pl-k1"))).toBe(false);
		expect(existsSync(join(owner.parentDir, "pl-k2"))).toBe(true);
		expect(existsSync(join(owner.parentDir, "pl-k3"))).toBe(true);
	}, 90_000);

	it("never removes a workspace that holds changes for being over the cap", async () => {
		const policy: WorkspacePolicy = { ...POLICY, retention: { kind: "keep-until-resolved" }, keptPerProject: 0 };
		const { dir } = await create("k1", policy);
		writeFileSync(join(dir, "new.txt"), "x");
		const recs = await releaseWorkspace({ ...owner, id: "k1", policy });
		expect(recs.map((r) => [r.removed, r.reason])).toEqual([[false, "keep-until-resolved"], [false, "changed"]]);
		expect(readFileSync(join(dir, "new.txt"), "utf8")).toBe("x");
	});

	it("a sweep evicts over the cap with the teardown of the workspace it removes", async () => {
		const policy: WorkspacePolicy = { ...POLICY, method: "clone", retention: { kind: "keep-until-resolved" }, keptPerProject: 9 };
		for (const id of ["v1", "v2"]) {
			await create(id, policy);
			await releaseWorkspace({ ...owner, id, policy });
			await new Promise((r) => setTimeout(r, 20));
		}
		const recs = await sweepWorkspaces({
			...owner,
			policy: (_project, id) => ({
				...policy,
				keptPerProject: 1,
				...(id === "v1" ? { teardown: both(nodeCmd("process.exit(0)")) } : {}),
			}),
			isLive: () => false,
			isResolved: () => false,
		});
		const evicted = recs.filter((r) => r.removed);
		expect(evicted.map((r) => [r.id, r.reason, r.teardown?.status])).toEqual([["v1", "over-cap", "ok"]]);
	}, 60_000);

	it("re-checks changes after teardown, and keeps what the teardown left", async () => {
		const policy: WorkspacePolicy = {
			...POLICY,
			teardown: both(nodeCmd("require('fs').writeFileSync('left.txt','x')")),
		};
		await create("t1", policy);
		const [rec] = await releaseWorkspace({ ...owner, id: "t1", policy });
		expect(rec).toMatchObject({ removed: false, reason: "changed" });
		expect(rec?.teardown?.status).toBe("ok");
	}, 60_000);

	it("never re-runs the teardown of a workspace already kept for its changes", async () => {
		const policy: WorkspacePolicy = {
			...POLICY,
			teardown: both(nodeCmd("require('fs').writeFileSync('left.txt','x')")),
		};
		await create("t3", policy);
		await releaseWorkspace({ ...owner, id: "t3", policy });
		const recs = await sweepWorkspaces({ ...owner, policy, isLive: () => false });
		expect(recs[0]).toMatchObject({ removed: false, reason: "changed" });
		expect(recs[0]?.teardown).toBeUndefined();
	}, 60_000);

	it("goes ahead with removal after a teardown hits its cap", async () => {
		const policy: WorkspacePolicy = { ...POLICY, teardown: both(nodeCmd("setTimeout(()=>{},20000)")) };
		await create("t2", policy);
		const [rec] = await releaseWorkspace({ ...owner, id: "t2", policy, teardownCapMs: 1_000 });
		expect(rec).toMatchObject({ removed: true, reason: "unchanged" });
		expect(rec?.teardown?.status).toBe("capped");
	}, 60_000);
});

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe("a script with no time limit", () => {
	const script = (name: string, code: string) => {
		const file = join(root, `${name}.cjs`);
		writeFileSync(file, code);
		return `"${process.execPath}" "${file}"`;
	};

	it("lets a silent setup run for as long as it takes", async () => {
		const go = join(root, "go");
		const setup = script(
			"quiet",
			`console.log('up'); setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(go)})) process.exit(0); }, 50);`,
		);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const made = await createWorkspace({
				...owner,
				id: "quiet",
				policy: { ...POLICY, setup: both(setup) },
				source: { kind: "local", repo, commit },
				onOutput: () => {
					void vi.advanceTimersByTimeAsync(60 * 60_000).then(() => writeFileSync(go, ""));
				},
			});
			expect(made.setup?.results.map((r) => r.status)).toEqual(["ok"]);
		} finally {
			vi.useRealTimers();
		}
	}, 60_000);

	it("a hung teardown holds only its own workspace: the sweep answers, the next one does not run it again, and a quit ends it", async () => {
		const pidFile = join(root, "down.pid");
		const hung: WorkspacePolicy = {
			...POLICY,
			teardown: both(
				script("down", `require('node:fs').appendFileSync(${JSON.stringify(pidFile)}, process.pid + ' '); setInterval(() => {}, 1000);`),
			),
		};
		await create("h1");
		await create("h2");
		const quit = new AbortController();
		const late: { dir: string; done: Promise<RemovalRecord> }[] = [];
		const sweep = async () => {
			const records = await sweepWorkspaces({
				...owner,
				policy: (_project, id) => (id === "h1" ? hung : POLICY),
				isLive: () => false,
				signal: quit.signal,
				onLate: (dir, done) => late.push({ dir, done }),
			});
			return records.map((r) => [r.id, r.removed, r.reason]);
		};
		const dir = join(owner.parentDir, "pl-h1");

		expect(await sweep()).toEqual([
			["h1", false, "superseded"],
			["h2", true, "unchanged"],
		]);
		expect(await sweep()).toEqual([["h1", false, "superseded"]]);
		expect(late.map((l) => l.dir)).toEqual([dir]);
		await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 30_000 });
		const pids = readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
		expect(pids).toHaveLength(1);

		quit.abort(new Error("quitting"));

		await expect(late[0]?.done).rejects.toThrow("quitting");
		await vi.waitFor(() => expect(pids.map(alive)).toEqual([false]), { timeout: 30_000 });
		expect(existsSync(dir)).toBe(true);
	}, 90_000);
});

describe("removal record branch", () => {
	const ALWAYS: WorkspacePolicy = { ...POLICY, retention: { kind: "always-remove" } };

	it("names the branch a removed worktree was on", async () => {
		const ws = await create("b1", ALWAYS);
		sh(ws.dir, "switch", "-q", "-c", "pl/walk5-notes");
		const [rec] = await releaseWorkspace({ ...owner, id: "b1", policy: ALWAYS });
		expect(rec).toMatchObject({ removed: true, branch: "pl/walk5-notes" });
		expect(existsSync(ws.dir)).toBe(false);
	}, 60_000);

	it("names the branch of a worktree the sweep removed", async () => {
		const ws = await create("b2", ALWAYS);
		sh(ws.dir, "switch", "-q", "-c", "pl/walk5-notes");
		const [rec] = await sweepWorkspaces({ ...owner, policy: ALWAYS, isLive: () => false });
		expect(rec).toMatchObject({ removed: true, branch: "pl/walk5-notes" });
	}, 60_000);

	it("says null for a removed worktree that was detached", async () => {
		const ws = await create("b3", ALWAYS);
		sh(ws.dir, "switch", "-q", "--detach");
		const [rec] = await releaseWorkspace({ ...owner, id: "b3", policy: ALWAYS });
		expect(rec).toMatchObject({ removed: true, branch: null });
	}, 60_000);

	it("names no branch when the workspace was kept", async () => {
		const ws = await create("b4");
		sh(ws.dir, "switch", "-q", "-c", "pl/walk5-notes");
		writeFileSync(join(ws.dir, "new.txt"), "x");
		const [rec] = await releaseWorkspace({ ...owner, id: "b4", policy: POLICY });
		expect(rec).toMatchObject({ removed: false, reason: "changed" });
		expect(rec).not.toHaveProperty("branch");
	}, 60_000);

	it("names no branch when the folder was already gone", async () => {
		const ws = await create("b5", ALWAYS);
		rmSync(ws.dir, { recursive: true, force: true });
		const [rec] = await releaseWorkspace({ ...owner, id: "b5", policy: ALWAYS });
		expect(rec).toMatchObject({ removed: true, reason: "gone" });
		expect(rec).not.toHaveProperty("branch");
	}, 60_000);
});

describe("guards", () => {
	const always: WorkspacePolicy = { ...POLICY, retention: { kind: "always-remove" } };

	it("never removes a workspace locked by someone else", async () => {
		const ws = await create("g1", always);
		sh(repo, "worktree", "unlock", ws.dir);
		sh(repo, "worktree", "lock", "--reason", "someone else", ws.dir);
		const [rec] = await releaseWorkspace({ ...owner, id: "g1", policy: always });
		expect(rec).toMatchObject({ removed: false, reason: "locked-by-other" });
		expect(existsSync(ws.dir)).toBe(true);
	}, 60_000);

	it("never removes a live run's workspace in a sweep", async () => {
		const ws = await create("g2", always);
		const recs = await sweepWorkspaces({ ...owner, policy: always, isLive: (id) => id === "g2" });
		expect(recs[0]).toMatchObject({ removed: false, reason: "live" });
		expect(existsSync(ws.dir)).toBe(true);
	}, 60_000);

	it("never removes one with a nested initialised checkout", async () => {
		const ws = await create("g3", always);
		sh(join(ws.dir), "init", "-q", "nested");
		const [rec] = await releaseWorkspace({ ...owner, id: "g3", policy: always });
		expect(rec).toMatchObject({ removed: false, reason: "nested-checkout" });
	}, 60_000);

	it("never removes a shared one that other worktrees hang off", async () => {
		const ws = await create("g4", { ...always, method: "clone" });
		sh(ws.dir, "worktree", "add", "-q", "--detach", join(root, "hanger"));
		const [rec] = await releaseWorkspace({ ...owner, id: "g4", policy: always });
		expect(rec).toMatchObject({ removed: false, reason: "shared" });
	}, 60_000);

	it("never removes a symlinked entry", async (ctx) => {
		const target = join(root, "elsewhere");
		mkdirSync(target);
		writeFileSync(join(target, "keep.txt"), "x");
		mkdirSync(owner.parentDir, { recursive: true });
		try {
			symlinkSync(target, join(owner.parentDir, "pl-g5"), "junction");
		} catch (cause) {
			ctx.skip(`symlinks need a privilege this machine lacks: ${cause}`);
			return;
		}
		const recs = await sweepWorkspaces({ ...owner, policy: always, isLive: () => false });
		expect(recs[0]).toMatchObject({ removed: false, reason: "symlinked" });
		expect(existsSync(join(target, "keep.txt"))).toBe(true);
	}, 60_000);

	it("sweeps only the owned prefix, never another product's entries", async () => {
		await create("dead", always);
		mkdirSync(join(owner.parentDir, "as-theirs"), { recursive: true });
		const theirs = await createWorkspace({
			parentDir: owner.parentDir,
			prefix: "as-",
			lockPrefix: "assayer ",
			id: "x",
			policy: always,
			source: { kind: "local", repo, commit },
		}).catch(() => null);
		const recs = await sweepWorkspaces({ ...owner, policy: always, isLive: () => false });
		expect(recs.map((r) => r.id)).toEqual(["dead"]);
		expect(recs[0]).toMatchObject({ removed: true });
		expect(readdirSync(owner.parentDir)).toContain("as-theirs");
		if (theirs) expect(existsSync(theirs.dir)).toBe(true);
	}, 60_000);
});

describe("policy precedence", () => {
	it("takes a project's own field over the global one, field by field", () => {
		const global: WorkspacePolicy = { method: "worktree", retention: { kind: "remove-unless-changed" }, keptPerProject: 10, submodules: "skip" };
		const { policy, inherited } = resolveWorkspacePolicy(global, { method: "clone", keptPerProject: undefined });
		expect(policy).toEqual({ method: "clone", retention: { kind: "remove-unless-changed" }, keptPerProject: 10, submodules: "skip" });
		expect(inherited.sort()).toEqual(["keptPerProject", "retention", "submodules"]);
	});

	it("lets the sweep apply each project's own policy", async () => {
		await create("pp1", POLICY, "keep-me");
		await create("pp2", POLICY, "drop-me");
		const recs = await sweepWorkspaces({
			...owner,
			isLive: () => false,
			policy: (project) =>
				project === "keep-me" ? { ...POLICY, retention: { kind: "keep-until-resolved" } } : { ...POLICY, retention: { kind: "always-remove" } },
		});
		const byId = Object.fromEntries(recs.map((r) => [r.id, r]));
		expect(byId.pp1).toMatchObject({ removed: false, reason: "keep-until-resolved" });
		expect(byId.pp2).toMatchObject({ removed: true, reason: "always-remove" });
	}, 60_000);
});

describe("attempts and late releases (#918)", () => {
	const always: WorkspacePolicy = { ...POLICY, retention: { kind: "always-remove" } };
	const list = () => sh(repo, "worktree", "list", "--porcelain");

	it("names the lock after the product's run and the attempt", async () => {
		const ws = await createWorkspace({ ...owner, id: "a1", lockLabel: "run-1", policy: always, source: { kind: "local", repo, commit } });
		expect(ws.lock).toMatch(/^prismalens run run-1 [0-9a-f]{8}$/);
		expect(list()).toContain(`locked ${ws.lock}`);
	}, 60_000);

	it("a late release of an earlier attempt leaves the workspace a later attempt re-added", async () => {
		const first = await create("a2", always);
		await releaseWorkspace({ ...owner, id: "a2", policy: always });
		const again = await create("a2", always);
		expect(again.lock).not.toBe(first.lock);

		const [late] = await releaseWorkspace({ ...owner, id: "a2", policy: always, onlyLock: first.lock });
		expect(late).toMatchObject({ removed: false, reason: "superseded" });
		expect(existsSync(again.dir)).toBe(true);
		expect(list()).toContain(`locked ${again.lock}`);

		const [own] = await releaseWorkspace({ ...owner, id: "a2", policy: always, onlyLock: again.lock });
		expect(own).toMatchObject({ removed: true });
		expect(list()).not.toContain("prismalens run");
	}, 60_000);

	it("re-adds a worktree a crash left registered and locked, at the same path", async () => {
		const first = await create("a3", always);
		rmSync(first.dir, { recursive: true, force: true });
		rmSync(`${first.dir}.workspace.json`, { force: true });
		const again = await create("a3", always);
		expect(readFileSync(join(again.dir, "a.txt"), "utf8")).toBe("a\n");
		expect(list().match(/prismalens run a3/g)).toHaveLength(1);
	}, 60_000);

	it("names a commit git confirms missing, and keeps git's own error otherwise", async () => {
		const missing = "0123456789abcdef0123456789abcdef01234567";
		await expect(
			createWorkspace({ ...owner, id: "a4", policy: always, source: { kind: "local", repo, commit: missing } }),
		).rejects.toMatchObject({ code: "commit-missing", message: `Commit ${missing} could not be checked out from this source` });
		expect(existsSync(join(owner.parentDir, "pl-a4"))).toBe(false);
		const notRepo = join(root, "not-a-repo");
		mkdirSync(notRepo);
		await expect(
			createWorkspace({ ...owner, id: "a5", policy: always, source: { kind: "local", repo: notRepo, commit: missing } }),
		).rejects.toMatchObject({ code: "git-failed" });
	}, 60_000);

	it("a checkout cut off at any point leaves no directory and no registration behind", async () => {
		for (const [i, delay] of [0, 5, 15, 40, 80, 160].entries()) {
			const ac = new AbortController();
			setTimeout(() => ac.abort(), delay);
			const id = `k${i}`;
			const ws = await createWorkspace({ ...owner, id, policy: always, source: { kind: "local", repo, commit }, signal: ac.signal }).catch(() => null);
			if (ws) await releaseWorkspace({ ...owner, id, policy: always });
			sh(repo, "worktree", "prune");
			expect(existsSync(join(owner.parentDir, `pl-${id}`))).toBe(false);
			expect(list()).not.toMatch(/prismalens run|initializing/);
		}
	}, 120_000);

	it("one entry that cannot be removed is recorded and the sweep goes on", async () => {
		await create("s1", always);
		await create("s2", always);
		const recs = await sweepWorkspaces({
			...owner,
			policy: always,
			isLive: (id) => {
				if (id === "s1") throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
				return false;
			},
		});
		const byId = Object.fromEntries(recs.map((r) => [r.id, r]));
		expect(byId.s1).toMatchObject({ removed: false, reason: "remove-failed" });
		expect(byId.s2).toMatchObject({ removed: true });
	}, 60_000);
});

describe("a checkout killed part way, before git wrote its index", () => {
	/** The folder as such a kill leaves it: no facts beside it, a.txt not written yet. */
	async function halfMade() {
		const { dir } = await create("half");
		rmSync(`${dir}.workspace.json`);
		rmSync(sh(dir, "rev-parse", "--path-format=absolute", "--git-path", "index"));
		rmSync(join(dir, "a.txt"));
		return dir;
	}
	const resume = () => resumeWorkspace({ ...owner, id: "half" });
	const discard = () => releaseWorkspace({ ...owner, id: "half", policy: POLICY });

	it("holds nothing of the person's: it is not taken up, and may be removed", async () => {
		const dir = await halfMade();
		writeFileSync(join(dir, ".gitignore"), "");
		expect(await resume()).toBeNull();
		expect(await discard()).toMatchObject([{ removed: true, reason: "unchanged" }]);
		expect(existsSync(dir)).toBe(false);
	});

	it.each([
		["a file the commit does not have", "notes.txt"],
		["a file that differs from the commit's", ".gitignore"],
	])("is kept for %s", async (_what, file) => {
		const dir = await halfMade();
		writeFileSync(join(dir, file), "mine\n");
		expect(await discard()).toMatchObject([{ removed: false, reason: "changed" }]);
		expect(readFileSync(join(dir, file), "utf8")).toBe("mine\n");
	});

	it("once taken up, is kept for a file its turn emptied", async () => {
		const dir = await halfMade();
		writeFileSync(join(dir, "notes.txt"), "mine\n");
		expect(await resume()).toMatchObject({ lock: expect.stringMatching(/^prismalens run half /) });
		rmSync(join(dir, "notes.txt"));
		writeFileSync(join(dir, ".gitignore"), "");
		expect(await discard()).toMatchObject([{ removed: false, reason: "changed" }]);
		expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("");
	});
});

it("a clone cut off after a commit, taken up by a start that then fails, is kept with the commit", async () => {
	const { dir } = await create("cut", { ...POLICY, method: "clone" });
	writeFileSync(join(dir, "a.txt"), "mine\n");
	sh(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "mine");
	const made = await resumeWorkspace({ ...owner, id: "cut" });
	expect(await releaseWorkspace({ ...owner, id: "cut", policy: POLICY, onlyLock: made?.lock })).toMatchObject([
		{ removed: false, reason: "changed" },
	]);
	expect(sh(dir, "log", "-1", "--format=%s").trim()).toBe("mine");
});

it("a folder with files and no repository of its own is kept, even inside another repository", async () => {
	owner = { ...owner, parentDir: join(repo, "build") };
	const dir = join(owner.parentDir, "pl-bare");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "notes.txt"), "mine\n");
	expect(await resumeWorkspace({ ...owner, id: "bare" })).toBeNull();
	expect(await releaseWorkspace({ ...owner, id: "bare", policy: POLICY })).toMatchObject([
		{ removed: false, reason: "changed" },
	]);
	expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("mine\n");
});

it.each(["worktree", "clone"] as const)("a %s never starts in a folder already there, and a failed start leaves its files", async (method) => {
	const dir = join(owner.parentDir, "pl-taken");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "notes.txt"), "mine\n");
	await expect(create("taken", { ...POLICY, method })).rejects.toMatchObject({ code: "workspace-exists" });
	expect(readdirSync(dir)).toEqual(["notes.txt"]);
	expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("mine\n");
});

describe("removeOrphanWorktree", () => {
	it("keeps a worktree whose HEAD moved to an unpushed commit while its removal waited in the admin queue", async () => {
		const remote = join(root, "remote.git");
		sh(root, "init", "-q", "--bare", remote);
		sh(repo, "remote", "add", "origin", remote);
		sh(repo, "push", "-q", "origin", "main");
		const orphan = await create("o1");
		const at = (name: string) => join(root, name).replaceAll("\\", "/");
		// The last check before the queue is `git status`, which runs this filter on a re-stamped file.
		writeFileSync(join(repo, ".git", "info", "attributes"), "a.txt filter=mark\n");
		sh(repo, "config", "filter.mark.clean", `touch '${at("checked")}'; cat`);
		utimesSync(join(orphan.dir, "a.txt"), new Date(0), new Date(0));
		// Holds the queue inside another workspace's `worktree add` until the checks have run, then commits.
		writeFileSync(
			join(repo, ".git", "hooks", "reference-transaction"),
			[
				"#!/bin/sh",
				'[ "$1" = prepared ] || exit 0',
				"grep -q refs/heads/gate || exit 0",
				// Once: the checkout after the add updates the branch again.
				`[ ! -f '${at("holding")}' ] || exit 0`,
				`touch '${at("holding")}'`,
				`i=0; while [ ! -f '${at("checked")}' ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done`,
				`[ -f '${at("checked")}' ] || exit 1`,
				"sleep 2",
				"unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX",
				`git -C '${orphan.dir.replaceAll("\\", "/")}' -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m unpushed`,
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		const holder = create("o2", { ...POLICY, branch: { kind: "named", name: "gate" } });
		for (let i = 0; i < 200 && !existsSync(join(root, "holding")); i++)
			await new Promise((r) => setTimeout(r, 50));
		expect(existsSync(join(root, "holding"))).toBe(true);

		const result = await removeOrphanWorktree(orphan.dir, owner.lockPrefix, false);
		await holder;

		expect(existsSync(join(orphan.dir, "a.txt"))).toBe(true);
		const head = sh(orphan.dir, "rev-parse", "HEAD");
		expect(sh(orphan.dir, "log", "-1", "--format=%s")).toBe("unpushed");
		expect(head).not.toBe(commit);
		expect(result?.removed ?? false).toBe(false);
	}, 60_000);
});

describe("lostWorktree", () => {
	it("names the branch git no longer lists a worktree for, and null for one that is gone too", async () => {
		sh(repo, "branch", "pl/work");
		const dir = join(root, "nowhere");
		expect(await lostWorktree(repo, dir, "pl/work")).toEqual({ branch: "pl/work", head: commit });
		expect(await lostWorktree(repo, dir, "pl")).toBeNull();
		expect(await lostWorktree(repo, dir)).toBeNull();
	});

	it("fails when git cannot list the worktrees, instead of finding none", async () => {
		await expect(lostWorktree(root, join(root, "nowhere"))).rejects.toThrow(/not a git repository/);
	});
});

describe("the user's scripts at a moment", () => {
	const env = process.env as Record<string, string>;
	/** Appends `word` to the log outside every workspace, after `ms`, then exits with `code`. */
	const say = (word: string, { code = 0, ms = 0 } = {}) =>
		both(
			nodeCmd(
				`setTimeout(()=>{require('fs').appendFileSync(require('path').resolve(process.env.PL_LOG),'${word};');process.exit(${code})},${ms})`,
			),
		);
	let log: string;
	const said = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
	beforeEach(() => {
		log = join(root, "scripts.log");
		process.env.PL_LOG = log;
	});
	afterEach(() => {
		delete process.env.PL_LOG;
	});

	const ok = { status: "ok", exitCode: 0, output: "" };

	it("runs them one at a time in order, and answers every one", async () => {
		const got = await runHooks(
			[{ name: "slow", ...say("a", { ms: 500 }) }, say("b"), { name: "last", ...say("c") }],
			{ cwd: root, env },
		);

		expect(said()).toBe("a;b;c;");
		expect(got).toEqual([{ name: "slow", ...ok }, ok, { name: "last", ...ok }]);
	}, 30_000);

	it("goes on after a script that fails, one that falls silent and one whose folder is missing", async () => {
		const got = await runHooks(
			[
				{ name: "fails", ...say("a", { code: 3 }) },
				{ name: "silent", ...say("never", { ms: 20_000 }) },
				{ name: "lost", in: "no/such", ...say("never") },
				{ name: "after", ...say("b") },
			],
			{ cwd: root, env, silenceMs: 2_000 },
		);

		expect(said()).toBe("a;b;");
		expect(got.map((r) => [r.name, r.status, r.exitCode])).toEqual([
			["fails", "failed", 3],
			["silent", "silent", null],
			["lost", "not-started", null],
			["after", "ok", 0],
		]);
		expect(got[2]?.output).toBe("The folder no/such does not exist.");
	}, 60_000);

	it("stops at an abort, running nothing after it", async () => {
		const ctl = new AbortController();
		const got = await runHooks(
			[
				{ name: "going", ...both(nodeCmd("console.log('go');setTimeout(()=>{},20000)")) },
				{ name: "never", ...say("b") },
			],
			{ cwd: root, env, signal: ctl.signal, onOutput: () => ctl.abort() },
		);

		expect(got.map((r) => [r.name, r.status])).toEqual([["going", "aborted"]]);
		expect(said()).toBe("");
	}, 60_000);

	it("skips a step with no command for this system, and answers nothing when none has one", async () => {
		const elsewhere =
			process.platform === "win32" ? { posix: say("x").posix } : { windows: say("x").windows };

		expect(await runHooks([{}, elsewhere], { cwd: root, env })).toEqual([]);
		const got = await runHooks([elsewhere, say("a")], { cwd: root, env });
		expect(said()).toBe("a;");
		expect(got).toEqual([ok]);
	}, 30_000);

	it("runs a step with `in` in that folder below the checkout", async () => {
		mkdirSync(join(root, "web"));
		const got = await runHooks(
			[{ in: "web", ...both(nodeCmd("process.stdout.write(process.cwd())")) }],
			{ cwd: root, env },
		);

		expect(got.map((r) => r.output)).toEqual([join(root, "web")]);
	}, 30_000);

	it("shares one cap across all of them, and never runs one left with no time", async () => {
		// Each is under the cap alone; together they pass it.
		const got = await runHooks(
			[
				say("a", { ms: 5_000 }),
				{ name: "second", ...say("b", { ms: 6_000 }) },
				{ name: "third", ...say("c") },
			],
			{ cwd: root, env, capMs: 9_000 },
		);

		expect(got.map((r) => r.status)).toEqual(["ok", "capped", "capped"]);
		expect(got[2]).toEqual({ name: "third", status: "capped", exitCode: null, output: "" });
		expect(said()).toBe("a;");
	}, 40_000);

	const scripted: WorkspacePolicy = {
		...POLICY,
		setup: say("setup"),
		teardown: say("teardown"),
		scripts: {
			made: [{ name: "made", ...say("made") }],
			removed: [{ name: "removed", ...say("removed") }],
		},
	};
	const resume = (id: string) => resumeWorkspace({ ...owner, id, lockLabel: "again" });
	const released = (id: string, policy: WorkspacePolicy) => releaseWorkspace({ ...owner, id, policy });

	it("runs setup then the made scripts, teardown then the removed ones, and again for a worktree made again", async () => {
		const made = await create("s1", scripted);
		expect(said()).toBe("setup;made;");
		expect(made.setup?.results).toEqual([ok, { name: "made", ...ok }]);
		expect(made.setup?.id).toMatch(/^[0-9a-f-]{36}$/);

		const again = await resume("s1");
		expect(said()).toBe("setup;made;");
		expect(again?.setup).toBeUndefined();
		expect(setupTrouble(made.dir)).toBeUndefined();

		const [gone] = await released("s1", scripted);
		expect(said()).toBe("setup;made;teardown;removed;");
		expect(gone).toMatchObject({ removed: true });
		expect(gone?.ran).toEqual([ok, { name: "removed", ...ok }]);
		expect(gone?.teardown).toEqual({ name: "removed", ...ok });

		const remade = await create("s1", scripted);
		expect(said()).toBe("setup;made;teardown;removed;setup;made;");
		expect(remade.setup?.id).not.toBe(made.setup?.id);
	}, 60_000);

	it("answers no setup when nothing ran", async () => {
		const made = await create("s0");

		expect("setup" in made).toBe(false);
		expect((await resume("s0"))?.setup).toBeUndefined();
		expect(setupTrouble(made.dir)).toBeUndefined();
		const [gone] = await released("s0", { ...POLICY, retention: { kind: "always-remove" } });
		expect([gone?.teardown, gone?.ran]).toEqual([undefined, undefined]);
	}, 60_000);

	it("a failed one still hands over the workspace, is told again to whoever takes it up, and still lets the folder go", async () => {
		const failing: WorkspacePolicy = {
			...POLICY,
			scripts: {
				made: [
					{ name: "broken", ...both(nodeCmd("process.stdout.write('x'.repeat(5000)+'END');process.exit(2)")) },
					{ name: "next", ...say("b") },
				],
				removed: [
					{ name: "first", ...say("c") },
					{ name: "broken", ...say("d", { code: 2 }) },
					{ name: "last", ...say("e") },
				],
			},
		};

		const made = await create("s2", failing);
		expect(made.setup?.results.map((r) => [r.name, r.status, r.exitCode, r.output.length])).toEqual([
			["broken", "failed", 2, 5003],
			["next", "ok", 0, 0],
		]);
		expect(existsSync(join(made.dir, "a.txt"))).toBe(true);

		const kept = { id: made.setup?.id, results: [
			{ name: "broken", status: "failed", exitCode: 2, output: `${"x".repeat(3997)}END` },
			{ name: "next", ...ok },
		] };
		expect((await resume("s2"))?.setup).toEqual(kept);
		expect(setupTrouble(made.dir)).toEqual(kept);

		const [gone] = await released("s2", failing);
		expect(said()).toBe("b;c;d;e;");
		expect(gone?.ran?.map((r) => [r.name, r.status])).toEqual([["first", "ok"], ["broken", "failed"], ["last", "ok"]]);
		expect(gone?.teardown).toMatchObject({ name: "broken", status: "failed", exitCode: 2 });
		expect(gone?.removed).toBe(true);
		expect(existsSync(made.dir)).toBe(false);
	}, 60_000);

	it("tells of a setup that was cut off", async () => {
		const made = await create("s3", scripted);
		writeFileSync(join(made.dir, "work.txt"), "kept");
		// As a process that died part way through the setup leaves it.
		const facts = `${made.dir}.workspace.json`;
		const { setup: _, ...side } = JSON.parse(readFileSync(facts, "utf8"));
		writeFileSync(facts, JSON.stringify({ ...side, ready: false }));

		const again = await resume("s3");

		expect(again?.setup?.results).toEqual([{ status: "aborted", exitCode: null, output: "" }]);
		expect(setupTrouble(made.dir)).toEqual(again?.setup);
	}, 60_000);
});
