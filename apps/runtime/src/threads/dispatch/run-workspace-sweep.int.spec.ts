// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_RUN_FILE } from "@prismalens/wire/config/harness";
import { DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/wire";
import {
	addRunWorktree,
	bindRun,
	keptWorkspaces,
	releaseWorktreesIn,
	removalsReported,
	removeKeptWorkspace,
	runIdOf,
	runWorktreeDir,
	setRunWorkspaceSource,
	unbindRun,
} from "../../agents/harness/run-worktree.js";
import { releaseSettledWorkspace, settleRun, sweepRunWorkspaces } from "./thread-run.js";

vi.setConfig({ testTimeout: 6_000 }); // slowest test 1827 ms; 3x, rounded up to the second, at least 5 s (#1154)

// A path that refuses deletion, as Windows does with EBUSY for a held file.
const stuck = vi.hoisted(() => ({ name: "" }));
vi.mock("../../host/config/held-files.js", async (importOriginal) => {
	const fs = await importOriginal<typeof import("../../host/config/held-files.js")>();
	return {
		...fs,
		rmSync: (path: Parameters<typeof fs.rmSync>[0], opts?: Parameters<typeof fs.rmSync>[1]) => {
			if (stuck.name && String(path).endsWith(stuck.name))
				throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${path}'`), { code: "EBUSY" });
			return fs.rmSync(path, opts);
		},
	};
});

describe("sweepRunWorkspaces (#743)", () => {
	let dir: string;
	let restoreHome: () => void;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pl-sweep-"));
		restoreHome = openTestHome(dir).restore;
	});
	afterEach(() => {
		restoreHome();
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps run data and leftovers through settlement, release and sweep", async () => {
		const id = "retained-run";
		const data = join(dir, "data", "runs", id);
		const state = join(dir, "state", "runs", id);
		mkdirSync(join(data, "attachments"), { recursive: true });
		mkdirSync(join(state, "home"), { recursive: true });
		mkdirSync(join(state, "config", "node_modules"), { recursive: true });
		const transcript = Buffer.from([0, 1, 255]);
		const attachment = Buffer.from([2, 3, 254]);
		writeFileSync(join(data, "transcript.jsonl"), transcript);
		writeFileSync(join(data, "attachments", "file"), attachment);
		writeFileSync(join(state, "home", "x"), "home");
		writeFileSync(join(state, "config", "node_modules", "x"), "module");
		writeFileSync(join(state, "harness.left"), "leftovers");
		await settleRun({ releaseLease: async () => {} }, id, false);
		expect(readFileSync(join(state, "harness.left"), "utf8")).toBe("leftovers");
		await releaseSettledWorkspace(id);
		await sweepRunWorkspaces();
		expect(readFileSync(join(data, "transcript.jsonl"))).toEqual(transcript);
		expect(readFileSync(join(data, "attachments", "file"))).toEqual(attachment);
		expect(existsSync(join(state, "home"))).toBe(false);
		expect(existsSync(join(state, "config", "node_modules"))).toBe(false);
		expect(readFileSync(join(state, "harness.left"), "utf8")).toBe("leftovers");
	});

	/** A run's real worktree, removed by the rule as soon as it is released. */
	async function withWorktree(id: string, run: (dest: string) => Promise<void>) {
		const settings = { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "always-remove" } as const };
		setRunWorkspaceSource({ global: () => settings, override: () => undefined, locations: () => [], record: () => {} });
		try {
			const repo = join(dir, "repo");
			const git = (args: string[], cwd: string) =>
				execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd }).toString().trim();
			git(["init", "-q", "-b", "main", repo], dir);
			git(["commit", "-q", "--allow-empty", "-m", "init"], repo);
			await bindRun(id, {});
			const dest = runWorktreeDir(id);
			await addRunWorktree(repo, dest, git(["rev-parse", "HEAD"], repo), id);
			await run(dest);
		} finally {
			unbindRun(id);
			setRunWorkspaceSource(null);
		}
	}

	it("a teardown that never ends holds only its own workspace, until PrismaLens quits", async () => {
		const pidFile = join(dir, "teardown.pid");
		const hang = join(dir, "hang.cjs");
		writeFileSync(
			hang,
			`require('node:fs').appendFileSync(${JSON.stringify(pidFile)}, process.pid + ' '); setInterval(() => {}, 1000);`,
		);
		const command = `"${process.execPath}" "${hang}"`;
		// The default rule keeps a workspace until its thread is resolved, so no teardown would run.
		const settings = {
			...DEFAULT_RUN_WORKSPACE_SETTINGS,
			retention: { kind: "always-remove" } as const,
			teardown: { posix: command, windows: command },
		};
		const quit = new AbortController();
		setRunWorkspaceSource({
			global: () => settings,
			override: () => undefined,
			locations: () => [],
			record: () => {},
			signal: quit.signal,
		});
		try {
			const repo = join(dir, "repo");
			const git = (args: string[], cwd: string) =>
				execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd }).toString().trim();
			git(["init", "-q", "-b", "main", repo], dir);
			git(["commit", "-q", "--allow-empty", "-m", "init"], repo);
			const head = git(["rev-parse", "HEAD"], repo);
			await bindRun("run-hung", {});
			const dest = runWorktreeDir("run-hung");
			await addRunWorktree(repo, dest, head, "run-hung");

			// Settle, then what boot and every later hour run.
			await releaseSettledWorkspace("run-hung");
			await sweepRunWorkspaces();
			await sweepRunWorkspaces();
			await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 20_000 });
			const pids = readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
			expect(pids).toHaveLength(1);

			// A follow-up waits for its own folder, and Stop ends the wait.
			const stop = new AbortController();
			const next = addRunWorktree(repo, dest, head, "run-hung", stop.signal);
			stop.abort(new Error("stopped by the person"));
			await expect(next).rejects.toThrow("stopped by the person");

			quit.abort();
			await removalsReported();
			await vi.waitFor(
				() => expect(() => process.kill(pids[0] as number, 0)).toThrow("ESRCH"),
				{ timeout: 20_000 },
			);
			expect(existsSync(dest)).toBe(true);
		} finally {
			quit.abort();
			unbindRun("run-hung");
			setRunWorkspaceSource(null);
		}
	}, 60_000);

	it("calls branchesKept once while the folder still exists, then releases it", async () => {
		await withWorktree("run-kept", async (dest) => {
			const seen: [string, boolean][] = [];
			const ports = {
				releaseLease: async () => {},
				branchesKept: async (id: string) => {
					seen.push([id, existsSync(dest)]);
				},
			};
			await settleRun(ports, "run-kept", false);
			expect(seen).toEqual([["run-kept", true]]);
			expect(existsSync(dest)).toBe(false);
		});
	});

	it("does not call branchesKept when the workspace is kept", async () => {
		await withWorktree("run-held", async (dest) => {
			const branchesKept = vi.fn(async () => {});
			await settleRun({ releaseLease: async () => {}, branchesKept }, "run-held", true);
			expect(branchesKept).toHaveBeenCalledTimes(0);
			expect(existsSync(dest)).toBe(true);
		});
	});

	it("still releases the folder and the lease when branchesKept rejects", async () => {
		await withWorktree("run-failed", async (dest) => {
			const branchesKept = vi.fn(async () => {
				throw new Error("database is locked");
			});
			const releaseLease = vi.fn(async () => {});
			await expect(settleRun({ releaseLease, branchesKept }, "run-failed", false)).resolves.toBeNull();
			expect(branchesKept).toHaveBeenCalledTimes(1);
			expect(releaseLease).toHaveBeenCalledTimes(1);
			expect(existsSync(dest)).toBe(false);
		});
	});

	it("removes the clone and harness home a crashed run left, and keeps its transcript", async () => {
		const crashed = join(dir, "state", "runs", "run-a");
		mkdirSync(join(crashed, "repo", "src"), { recursive: true });
		mkdirSync(join(crashed, "home"), { recursive: true });
		writeFileSync(join(crashed, "transcript.jsonl"), "{}\n");
		const clean = join(dir, "state", "runs", "run-b");
		mkdirSync(clean, { recursive: true });
		writeFileSync(join(clean, "transcript.jsonl"), "{}\n");

		expect(await sweepRunWorkspaces()).toBe(1);
		expect(existsSync(join(crashed, "repo"))).toBe(false);
		expect(existsSync(join(crashed, "home"))).toBe(false);
		expect(existsSync(join(crashed, "transcript.jsonl"))).toBe(true);
		expect(existsSync(join(clean, "transcript.jsonl"))).toBe(true);
	});

	it("sweeps the repos/ a crashed multi-repo run left (#747)", async () => {
		const crashed = join(dir, "state", "runs", "run-c");
		mkdirSync(join(crashed, "repos", "api"), { recursive: true });

		expect(await sweepRunWorkspaces()).toBe(1);
		expect(existsSync(join(crashed, "repos"))).toBe(false);
	});

	it("sweeps the worktree dir a crashed run left, counting the run once (#918)", async () => {
		mkdirSync(join(dir, "state", "runs", "run-d", "home"), { recursive: true });
		mkdirSync(join(dir, "worktrees", "pl-run-d", "api"), { recursive: true });
		mkdirSync(join(dir, "worktrees", "not-ours"), { recursive: true });

		expect(await sweepRunWorkspaces()).toBe(1);
		expect(existsSync(join(dir, "worktrees", "pl-run-d"))).toBe(false);
		expect(existsSync(join(dir, "worktrees", "not-ours"))).toBe(true);
	});

	it("removes the gateway run file holding a run's bearer with the whole of config (#848, OBJ-029, #1487)", async () => {
		const config = join(dir, "state", "runs", "run-d", "config");
		mkdirSync(config, { recursive: true });
		writeFileSync(join(config, GATEWAY_RUN_FILE), "{}");
		writeFileSync(join(config, "other.json"), "{}");

		expect(await sweepRunWorkspaces()).toBe(1);
		expect(existsSync(join(config, GATEWAY_RUN_FILE))).toBe(false);
		expect(existsSync(config)).toBe(false);
	});

	it("a worktree entry that cannot be removed is logged and skipped; the other entries and runs/ are still swept (#918)", async () => {
		mkdirSync(join(dir, "worktrees", "pl-run-stuck"), { recursive: true });
		mkdirSync(join(dir, "worktrees", "pl-run-ok"), { recursive: true });
		const config = join(dir, "state", "runs", "run-e", "config");
		mkdirSync(config, { recursive: true });
		writeFileSync(join(config, GATEWAY_RUN_FILE), "{}");
		stuck.name = "pl-run-stuck";
		try {
			expect(await sweepRunWorkspaces()).toBe(2);
		} finally {
			stuck.name = "";
		}
		expect(existsSync(join(dir, "worktrees", "pl-run-stuck"))).toBe(true);
		expect(existsSync(join(dir, "worktrees", "pl-run-ok"))).toBe(false);
		expect(existsSync(join(config, GATEWAY_RUN_FILE))).toBe(false);
	});

	it("leaves everything a run a restart interrupted left, until it is resumed (#981)", async () => {
		const cut = join(dir, "state", "runs", "run-cut");
		mkdirSync(join(cut, "repo", "src"), { recursive: true });
		mkdirSync(join(cut, "home"), { recursive: true });
		mkdirSync(join(dir, "worktrees", "pl-run-cut", "api"), { recursive: true });
		mkdirSync(join(dir, "state", "runs", "run-done", "home"), { recursive: true });

		expect(await sweepRunWorkspaces({ isInterrupted: (id) => id === "run-cut" })).toBe(1);
		expect(existsSync(join(cut, "repo", "src"))).toBe(true);
		expect(existsSync(join(cut, "home"))).toBe(true);
		expect(existsSync(join(dir, "worktrees", "pl-run-cut", "api"))).toBe(true);
		expect(existsSync(join(dir, "state", "runs", "run-done", "home"))).toBe(false);
	});

	it("removes the run file of a run it keeps, interrupted or pending, since a crashed run never reached its end (#1180 §3.3)", async () => {
		const files = ["run-cut", "run-pending"].map((id) => {
			const config = join(dir, "state", "runs", id, "config");
			mkdirSync(join(config, "skills"), { recursive: true });
			writeFileSync(join(config, GATEWAY_RUN_FILE), "{}");
			return config;
		});
		writeFileSync(join(files[0], "..", "harness.left"), "{}");
		writeFileSync(join(files[1], "..", "harness.pid"), "{}");
		await sweepRunWorkspaces({ isInterrupted: (id) => id === "run-cut", isLive: (id) => id === "run-pending" });
		expect(files.map((c) => [existsSync(join(c, GATEWAY_RUN_FILE)), existsSync(join(c, "skills"))])).toEqual([
			[false, true],
			[false, true],
		]);
	});

	it("keeps a pending follow-up's expired keep-days workspace and run dir at boot", async () => {
		const settings = { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "keep-days", days: 2 } as const };
		setRunWorkspaceSource({
			global: () => settings,
			override: () => undefined,
			locations: () => [],
			record: () => {},
		});
		try {
			const repo = join(dir, "repo");
			const git = (args: string[], cwd: string) => execFileSync("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
			git(["init", "-q", "-b", "main", repo], dir);
			writeFileSync(join(repo, "a.txt"), "v1");
			git(["add", "a.txt"], repo);
			git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "init"], repo);
			const head = git(["rev-parse", "HEAD"], repo).toString().trim();
			await bindRun("run-next", {});
			const dest = runWorktreeDir("run-next");
			await addRunWorktree(repo, dest, head, "run-next");
			await releaseWorktreesIn(dest);
			unbindRun("run-next");
			const side = JSON.parse(readFileSync(`${dest}.workspace.json`, "utf8"));
			const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
			writeFileSync(`${dest}.workspace.json`, JSON.stringify({ ...side, keptAt: old }));
			mkdirSync(join(dir, "state", "runs", "run-next", "home"), { recursive: true });

			expect(await sweepRunWorkspaces({ isLive: (id) => id === "run-next" })).toBe(0);
			expect(existsSync(join(dest, "a.txt"))).toBe(true);
			expect(existsSync(join(dir, "state", "runs", "run-next", "home"))).toBe(true);
			// Once it is no longer pending, its own expiry applies.
			expect(await sweepRunWorkspaces()).toBe(1);
			expect(existsSync(dest)).toBe(false);
		} finally {
			setRunWorkspaceSource(null);
		}
	});

	function writeAll(files: string[]) {
		for (const file of files) {
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, "kept?");
		}
	}

	it("settled teardown removes all of config and gh (#1487)", async () => {
		const state = join(dir, "state", "runs", "settled-run");
		writeAll([join(state, "config", "other.json"), join(state, "gh", "hosts.yml")]);

		await releaseSettledWorkspace("settled-run");

		expect({ config: existsSync(join(state, "config")), gh: existsSync(join(state, "gh")) }).toEqual({
			config: false,
			gh: false,
		});
	});

	it("settled teardown keeps the run's data and snapshots when its worktree is gone (#1487)", async () => {
		const files = [
			join(dir, "data", "runs", "settled-run", "transcript.jsonl"),
			join(dir, "data", "snapshots", "settled-run", "HEAD"),
		];
		writeAll(files);
		expect(existsSync(join(dir, "worktrees", "pl-settled-run"))).toBe(false);

		await releaseSettledWorkspace("settled-run");

		expect(files.map((file) => existsSync(file) && readFileSync(file, "utf8"))).toEqual(["kept?", "kept?"]);
	});

	it.each(["harness.pid", "harness.left"])(
		"the boot sweep leaves the whole state of a run still holding %s (#1487)",
		async (receipt) => {
			const state = join(dir, "state", "runs", "run-unclassified");
			const files = [
				receipt,
				join("home", "x"),
				join("repo", "x"),
				join("repos", "api", "x"),
				join("unmapped", "x"),
				join("config", "other.json"),
				join("config", "node_modules", "x"),
				join("gh", "hosts.yml"),
			];
			for (const file of files) {
				mkdirSync(join(state, file, ".."), { recursive: true });
				writeFileSync(join(state, file), "{}");
			}

			const swept = await sweepRunWorkspaces();

			expect(files.filter((file) => !existsSync(join(state, file)))).toEqual([]);
			expect(swept).toBe(0);
		},
	);

	/** A thread's folder holding the worktrees `a/api` and `b/api`; `a/api` holds a change. */
	async function nested(id: string) {
		setRunWorkspaceSource({
			global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } }),
			override: () => undefined,
			locations: () => [],
			record: () => {},
		});
		const git = (cwd: string, ...args: string[]) =>
			execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd }).toString().trim();
		await bindRun(id, {});
		const top = runWorktreeDir(id);
		const out: string[] = [];
		for (const half of ["a", "b"]) {
			const repo = join(dir, `${id}-${half}`);
			mkdirSync(repo);
			writeFileSync(join(repo, "a.txt"), "v1");
			git(repo, "init", "-q", "-b", "main");
			git(repo, "add", "a.txt");
			git(repo, "commit", "-q", "-m", "init");
			const dest = join(top, half, "api");
			await addRunWorktree(repo, dest, git(repo, "rev-parse", "HEAD"), id);
			out.push(dest);
		}
		const [dirty, clean] = out as [string, string];
		writeFileSync(join(dirty, "change.txt"), "work");
		unbindRun(id);
		return { top, dirty, clean };
	}

	it("nested destinations a/api and b/api: release keeps the dirty one and removes the clean one", async () => {
		try {
			const t = await nested("run-nested");
			await releaseWorktreesIn(t.top);
			expect([existsSync(join(t.dirty, "change.txt")), existsSync(t.clean)]).toEqual([true, false]);
		} finally {
			setRunWorkspaceSource(null);
		}
	});

	it("nested destinations a/api and b/api: the sweep keeps the dirty one and removes the clean one", async () => {
		try {
			const t = await nested("run-swept");
			expect(await sweepRunWorkspaces()).toBe(0);
			expect([existsSync(join(t.dirty, "change.txt")), existsSync(t.clean)]).toEqual([true, false]);
		} finally {
			setRunWorkspaceSource(null);
		}
	});

	it("lists a kept worktree nested in a thread's folder, so the person can see and remove it", async () => {
		try {
			const t = await nested("run-listed");
			await releaseWorktreesIn(t.top);
			expect(keptWorkspaces("run-listed", true).map((w) => w.dir)).toEqual([t.dirty]);
		} finally {
			setRunWorkspaceSource(null);
		}
	});

	/** A thread's folder whose repositories are gone, so only what the test puts there is left. */
	function emptied(id: string) {
		setRunWorkspaceSource({
			global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } }),
			override: () => undefined,
			locations: () => [],
			record: () => {},
		});
		const top = runWorktreeDir(id);
		mkdirSync(top, { recursive: true });
		return top;
	}

	describe.each([
		["a turn's end", (top: string) => releaseWorktreesIn(top)],
		["the sweep", () => sweepRunWorkspaces()],
	])("%s", (_what, clean) => {
		afterEach(() => setRunWorkspaceSource(null));

		it("keeps a file the agent made beside the repositories, and still removes the clean one of those", async () => {
			const t = await nested("run-loose");
			mkdirSync(join(t.top, "notes"));
			writeFileSync(join(t.top, "notes", "plan.md"), "mine");
			await clean(t.top);
			expect([existsSync(t.dirty), existsSync(t.clean)]).toEqual([true, false]);
			expect(readFileSync(join(t.top, "notes", "plan.md"), "utf8")).toBe("mine");
		});

		it("keeps a folder that holds only the agent's file", async () => {
			const top = emptied("run-only-loose");
			writeFileSync(join(top, "plan.md"), "mine");
			await clean(top);
			expect(readFileSync(join(top, "plan.md"), "utf8")).toBe("mine");
		});

		it("keeps a folder whose only file is the agent's own, named like one PrismaLens writes", async () => {
			const top = emptied("run-named-alike");
			writeFileSync(join(top, "report.workspace.json"), '{"mine":true}');
			await clean(top);
			expect(readFileSync(join(top, "report.workspace.json"), "utf8")).toBe('{"mine":true}');
		});

		it("removes a folder that holds only PrismaLens's own files", async () => {
			const top = emptied("run-own-files");
			mkdirSync(join(top, ".prismalens-handoff"));
			writeFileSync(join(top, ".prismalens-handoff", ".gitignore"), "*\n");
			writeFileSync(join(top, ".prismalens-handoff", "transcript.md"), "ours");
			const left = { id: "api", method: "worktree", createdAt: "2026-01-01T00:00:00.000Z" };
			writeFileSync(join(top, "api.workspace.json"), JSON.stringify(left));
			await clean(top);
			expect(existsSync(top)).toBe(false);
		});

		it.each([
			["keeps a clone the agent changed", true],
			["removes a clone the agent left as it was", false],
		])("%s", async (_name, changed) => {
			const origin = join(dir, "cloned-from");
			mkdirSync(origin);
			writeFileSync(join(origin, "a.txt"), "v1");
			const git = (...args: string[]) =>
				execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd: origin });
			git("init", "-q", "-b", "main");
			git("add", "a.txt");
			git("commit", "-q", "-m", "init");
			const top = emptied("run-cloned");
			git("clone", "-q", origin, join(top, "lib"));
			if (changed) writeFileSync(join(top, "lib", "new.txt"), "mine");
			await clean(top);
			expect([existsSync(top), existsSync(join(top, "lib", "new.txt"))]).toEqual([changed, changed]);
		});
	});

	it("a turn's end keeps a folder that is itself a clone another worktree hangs off", async () => {
		try {
			const t = await nested("run-shared-from");
			const top = emptied("run-shared");
			execFileSync("git", ["clone", "-q", t.clean, top], { stdio: "ignore" });
			const outside = join(dir, "outside");
			execFileSync("git", ["worktree", "add", "-q", "--detach", outside], { cwd: top });
			await releaseWorktreesIn(top);
			expect(execFileSync("git", ["status", "--porcelain"], { cwd: outside }).toString()).toBe("");
		} finally {
			setRunWorkspaceSource(null);
		}
	});

	describe("a folder kept only for loose files", () => {
		afterEach(() => setRunWorkspaceSource(null));

		it("is listed as one kept folder", () => {
			const top = emptied("run-row");
			mkdirSync(join(top, "notes"));
			writeFileSync(join(top, "notes", "plan.md"), "mine");
			expect(keptWorkspaces("run-row", true).map((w) => w.dir)).toEqual([top]);
		});

		it("is listed when all it holds is a clone the agent made", () => {
			const top = emptied("run-row-clone");
			mkdirSync(join(top, "lib"));
			execFileSync("git", ["init", "-q"], { cwd: join(top, "lib") });
			expect(keptWorkspaces("run-row-clone", true).map((w) => w.dir)).toEqual([top]);
		});

		it("is not listed when it holds only PrismaLens's own files, or nothing", () => {
			emptied("run-row-empty");
			const top = emptied("run-row-own");
			mkdirSync(join(top, ".prismalens-handoff"));
			writeFileSync(join(top, ".prismalens-handoff", "transcript.md"), "ours");
			expect(keptWorkspaces(undefined, true)).toEqual([]);
		});

		it("waits behind its worktrees: they are listed first, and it once they are removed", async () => {
			const t = await nested("run-row-after");
			await releaseWorktreesIn(t.top);
			writeFileSync(join(t.top, "plan.md"), "mine");
			expect(keptWorkspaces("run-row-after", true).map((w) => w.dir)).toEqual([t.dirty]);
			expect(await removeKeptWorkspace(t.dirty)).toEqual({ removed: true, reason: "removed-by-user" });
			expect(keptWorkspaces("run-row-after", true).map((w) => w.dir)).toEqual([t.top]);
			expect(readFileSync(join(t.top, "plan.md"), "utf8")).toBe("mine");
		});

		it("goes when the person removes it, and the history says who did", async () => {
			const top = emptied("run-row-gone");
			writeFileSync(join(top, "plan.md"), "mine");
			const recorded: unknown[] = [];
			setRunWorkspaceSource({
				global: () => DEFAULT_RUN_WORKSPACE_SETTINGS,
				override: () => undefined,
				locations: () => [],
				record: (r) => recorded.push(...r),
			});
			expect(await removeKeptWorkspace(top)).toEqual({ removed: true, reason: "removed-by-user" });
			expect(existsSync(top)).toBe(false);
			expect(recorded).toMatchObject([
				{
					runId: "run-row-gone",
					dir: top,
					removed: true,
					reason: "removed-by-user",
					at: expect.any(String),
					teardown: null,
				},
			]);
		});

		it("stays, and the answer says why, when the system refuses to delete it", async () => {
			const top = emptied("run-row-stuck");
			writeFileSync(join(top, "plan.md"), "mine");
			stuck.name = "pl-run-row-stuck";
			try {
				expect(await removeKeptWorkspace(top)).toEqual({ removed: false, reason: "remove-failed" });
			} finally {
				stuck.name = "";
			}
			expect(readFileSync(join(top, "plan.md"), "utf8")).toBe("mine");
		});

		it("stays while a worktree is still in it", async () => {
			const t = await nested("run-row-holds");
			expect(await removeKeptWorkspace(t.top)).toEqual({ removed: false, reason: "nested-checkout" });
			expect(existsSync(join(t.dirty, "change.txt"))).toBe(true);
		});

		const deep = (top: string) => {
			const at = join(top, ...Array.from({ length: 14 }, (_, i) => `d${i}`));
			mkdirSync(at, { recursive: true });
			writeFileSync(join(at, "index.js"), "installed");
			return at;
		};

		it("goes when the person removes it, however deep its files sit", async () => {
			const top = emptied("run-row-deep");
			deep(top);
			expect(await removeKeptWorkspace(top)).toEqual({ removed: true, reason: "removed-by-user" });
			expect(existsSync(top)).toBe(false);
		});

		it("goes with the links in it when the person removes it, and what they point at stays", async () => {
			const top = emptied("run-row-links");
			const target = join(dir, "package");
			mkdirSync(target);
			writeFileSync(join(target, "index.js"), "shared");
			mkdirSync(join(top, "node_modules"));
			symlinkSync(target, join(top, "node_modules", "package"), "junction");
			expect(await removeKeptWorkspace(top)).toEqual({ removed: true, reason: "removed-by-user" });
			expect([existsSync(top), readFileSync(join(target, "index.js"), "utf8")]).toEqual([false, "shared"]);
		});

		it.each(["worktree", "clone"])("stays while a %s sits 14 folders down in it", async (kind) => {
			const t = await nested(`run-row-from-${kind}`);
			const top = emptied(`run-row-deep-${kind}`);
			const made = join(deep(top), "side");
			const args = kind === "clone" ? ["clone", "-q", t.clean, made] : ["worktree", "add", "-q", "--detach", made];
			execFileSync("git", args, { cwd: t.clean, stdio: "ignore" });
			expect(await removeKeptWorkspace(top)).toEqual({ removed: false, reason: "nested-checkout" });
			expect(existsSync(join(made, "a.txt"))).toBe(true);
		});

		it("is listed when it holds a worktree the agent made itself, which Remove leaves alone", async () => {
			const t = await nested("run-row-agent");
			const top = emptied("run-row-agents-own");
			const made = join(top, "side");
			execFileSync("git", ["worktree", "add", "-q", "--detach", made], { cwd: t.dirty });
			expect(keptWorkspaces("run-row-agents-own", true).map((w) => w.dir)).toEqual([top]);
			expect(await removeKeptWorkspace(top)).toEqual({ removed: false, reason: "nested-checkout" });
			expect(existsSync(join(made, "a.txt"))).toBe(true);
		});
	});

	describe("the scratch folder of a thread with no repository", () => {
		const scratch = (id: string) => {
			const top = join(dir, "state", "runs", id, "unmapped");
			mkdirSync(top, { recursive: true });
			return top;
		};

		it("is listed for its own thread while it holds a file, and never when empty", () => {
			const top = scratch("run-scratch");
			writeFileSync(join(top, "plan.md"), "mine");
			scratch("run-scratch-empty");
			expect(keptWorkspaces(undefined, true).map((w) => w.dir)).toEqual([top]);
			expect(keptWorkspaces("run-scratch", true).map((w) => w.dir)).toEqual([top]);
			expect(keptWorkspaces("run-scratch-empty", true)).toEqual([]);
			expect(runIdOf(top)).toBe("run-scratch");
		});

		it.each([
			["a settle", () => releaseSettledWorkspace("run-scratch-named")],
			["the sweep", () => sweepRunWorkspaces({ hasRun: async () => true })],
		])("stays through %s when its only file reads like one PrismaLens writes", async (_what, clean) => {
			const file = join(scratch("run-scratch-named"), "report.workspace.json");
			const body = JSON.stringify({ id: "report", method: "clone", createdAt: "2026-01-01T00:00:00.000Z" });
			writeFileSync(file, body);
			await clean();
			expect(readFileSync(file, "utf8")).toBe(body);
		});

		it("is listed when it cannot be read, and Remove says it failed", async () => {
			const top = scratch("run-scratch-unread");
			rmSync(top, { recursive: true });
			// A file in its place: reading the folder fails on every platform.
			writeFileSync(top, "");
			expect(keptWorkspaces("run-scratch-unread", true).map((w) => w.dir)).toEqual([top]);
			expect(await removeKeptWorkspace(top)).toEqual({ removed: false, reason: "remove-failed" });
			expect(existsSync(top)).toBe(true);
		});

		it("the other kept folders are listed when the scratch folders cannot be read", () => {
			const top = emptied("run-row-beside");
			writeFileSync(join(top, "plan.md"), "mine");
			rmSync(join(dir, "state", "runs"), { recursive: true, force: true });
			mkdirSync(join(dir, "state"), { recursive: true });
			writeFileSync(join(dir, "state", "runs"), "");
			expect(keptWorkspaces(undefined, true).map((w) => w.dir)).toEqual([top]);
		});

		it("stays when it is a repository that a worktree elsewhere hangs off", async () => {
			const t = await nested("run-scratch-from");
			const top = scratch("run-scratch-shared");
			execFileSync("git", ["clone", "-q", t.clean, top], { stdio: "ignore" });
			const outside = join(dir, "outside");
			execFileSync("git", ["worktree", "add", "-q", "--detach", outside], { cwd: top });
			expect(await removeKeptWorkspace(top)).toEqual({ removed: false, reason: "shared" });
			expect(execFileSync("git", ["status", "--porcelain"], { cwd: outside }).toString()).toBe("");
		});

		it("goes when the person removes it, and the thread's other files stay", async () => {
			const top = scratch("run-scratch-gone");
			writeFileSync(join(top, "plan.md"), "mine");
			const receipt = join(top, "..", "harness.left");
			writeFileSync(receipt, "leftovers");
			expect(await removeKeptWorkspace(top)).toEqual({ removed: true, reason: "removed-by-user" });
			expect([existsSync(top), readFileSync(receipt, "utf8")]).toEqual([false, "leftovers"]);
		});

		it("stays while its thread is working in it", async () => {
			const top = scratch("run-scratch-live");
			writeFileSync(join(top, "plan.md"), "mine");
			await bindRun("run-scratch-live", {});
			try {
				expect(await removeKeptWorkspace(top)).toEqual({ removed: false, reason: "live" });
			} finally {
				unbindRun("run-scratch-live");
			}
			expect(readFileSync(join(top, "plan.md"), "utf8")).toBe("mine");
		});
	});

	it("Always remove takes the projects at a turn's own end, and nothing the agent made beside them", async () => {
		try {
			const t = await nested("run-always");
			setRunWorkspaceSource({
				global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "always-remove" } }),
				override: () => undefined,
				locations: () => [],
				record: () => {},
			});
			writeFileSync(join(t.top, "plan.md"), "mine");
			mkdirSync(join(t.top, "notes"));
			writeFileSync(join(t.top, "notes", "idea.md"), "mine");
			for (const name of ["changed", "same"])
				execFileSync("git", ["clone", "-q", t.clean, join(t.top, name)], { stdio: "ignore" });
			writeFileSync(join(t.top, "changed", "new.txt"), "mine");
			const there = () => ["plan.md", "notes/idea.md", "changed/new.txt", "same"].map((f) => existsSync(join(t.top, f)));

			await releaseWorktreesIn(t.top, undefined, "keep-work");
			expect([existsSync(join(t.dirty, "change.txt")), ...there()]).toEqual([true, true, true, true, false]);

			await releaseWorktreesIn(t.top);
			expect([existsSync(t.dirty), ...there()]).toEqual([false, true, true, true, false]);
		} finally {
			setRunWorkspaceSource(null);
		}
	});

	it("does nothing before any run exists", async () => {
		expect(await sweepRunWorkspaces()).toBe(0);
	});
});
