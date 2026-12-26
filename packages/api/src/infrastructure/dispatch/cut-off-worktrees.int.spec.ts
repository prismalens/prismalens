// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A turn cut off by a crash or a kill, then resumed: the thread's folder is taken up as it was left. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type InvestigationJobData,
	type RunWorkspace,
	type RunWorkspaceSettings,
} from "@prismalens/contracts";
import { MACHINE_CREDENTIAL } from "../../core/harness/git-credential.js";
import { RepoSourceService } from "../../core/harness/repo-source.service.js";
import {
	bindRun,
	releaseWorktreesIn,
	runWorktreeDir,
	setRunWorkspaceSource,
	unbindRun,
} from "../../core/harness/run-worktree.js";
import runInvestigationJob, {
	logWorkspaceSetup,
	rebuildWorkspace,
	releaseSettledWorkspace,
	runDirFor,
	sweepRunWorkspaces,
} from "./investigation-run.js";
import { SHUTDOWN_REASON } from "./run-abort.js";
import type { RunPorts } from "./run-ports.js";

const agent = vi.hoisted(() => ({ turn: vi.fn() }));
vi.mock("@prismalens/engine", async (importOriginal) => ({
	...(await importOriginal<typeof import("@prismalens/engine")>()),
	conductRun: agent.turn,
}));

vi.setConfig({ testTimeout: 60_000 });

const ID = "cut-1";
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd })
		.toString()
		.trimEnd();

let tmp: string;
let restoreHome: () => void;
let settings: RunWorkspaceSettings;
let events: { kind: string; name: string; where?: string; status: string; exitCode: number | null }[];

/** The thread's stored events. */
let log: unknown[] = [];
const service = new RepoSourceService();
const ports = () =>
	({
		snapshotWith: async (
			target: { url: string; branch?: string },
			dest: string,
			signal?: AbortSignal,
			at?: string,
			runId?: string,
			onOutput?: (chunk: string) => void,
		) => ({
			snap: await service.snapshot(
				{ kind: "folder", source: target.url, ...(target.branch ? { branch: target.branch } : {}) },
				dest,
				signal,
				at,
				runId,
				onOutput,
			),
			credential: MACHINE_CREDENTIAL.display,
		}),
		lastEventSeq: async () => 0,
		signed: async (_id, event) => event,
		appendEvents: async (_id: string, added: unknown[]) => void log.push(...added),
		events: async () => log,
	}) as unknown as RunPorts;

function repo(name: string) {
	const dir = join(tmp, name);
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "core.autocrlf", "false");
	for (const file of ["edited.txt", "staged.txt", "committed.txt"]) writeFileSync(join(dir, file), "v1\n");
	writeFileSync(join(dir, ".gitignore"), "ignored/\n");
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", "init");
	return { name, url: dir, head: git(dir, "rev-parse", "HEAD") };
}

/** The thread's recorded workspace: one repository in its folder, or each at its place in it. */
function recorded(repos: ReturnType<typeof repo>[]): RunWorkspace {
	const top = runWorktreeDir(ID);
	return {
		layout: repos.length > 1 ? "multi" : "single",
		cwd: top,
		repos: repos.map((r) => ({
			name: r.name,
			dir: repos.length > 1 ? join(top, "code", r.name) : top,
			head: r.head,
			sourceKind: "folder" as const,
			url: r.url,
			connectionId: null,
			branch: null,
			subPath: null,
		})),
	};
}

/** The turn's start: the settings bound, then every folder taken up again or made. */
async function startTurn(ws: RunWorkspace) {
	await bindRun(ID, { recorded: ws.cwd });
	await rebuildWorkspace(ws, ID, "Agent", ports());
}

/** What a killed app leaves: nothing it holds in memory, and every folder as it was. */
const kill = () => unbindRun(ID);

async function endTurn(ws: RunWorkspace) {
	await releaseWorktreesIn(ws.cwd);
	unbindRun(ID);
}

/** An edit, a staged edit, a new file and a local commit; answers what must be there afterwards. */
function work(dir: string, turn: string) {
	writeFileSync(join(dir, "committed.txt"), `committed in ${turn}\n`);
	git(dir, "commit", "-q", "-am", turn);
	writeFileSync(join(dir, "staged.txt"), `staged in ${turn}\n`);
	git(dir, "add", "staged.txt");
	writeFileSync(join(dir, "edited.txt"), `edited in ${turn}\n`);
	writeFileSync(join(dir, `new-${turn}.txt`), `new in ${turn}\n`);
}

function seen(dir: string) {
	const read = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : null);
	return {
		status: git(dir, "status", "--porcelain", "--untracked-files=all").split("\n"),
		commits: git(dir, "log", "--format=%s").split("\n"),
		files: ["committed.txt", "staged.txt", "edited.txt", "new-one.txt", "new-two.txt"].map(read),
	};
}

const AFTER_ONE = {
	status: [" M edited.txt", "M  staged.txt", "?? new-one.txt"],
	commits: ["one", "init"],
	files: ["committed in one\n", "staged in one\n", "edited in one\n", "new in one\n", null],
};

const sidecar = (dir: string) => `${dir}.workspace.json`;
const facts = (dir: string) => JSON.parse(readFileSync(sidecar(dir), "utf8"));
/** The facts beside the folder as a version before `ready`, or a setup cut off part way, leaves them. */
function setReady(dir: string, ready: boolean | undefined) {
	const { ready: _, ...rest } = facts(dir);
	writeFileSync(sidecar(dir), JSON.stringify(ready === undefined ? rest : { ...rest, ready }));
}

async function setupLines() {
	events = [];
	await logWorkspaceSetup(ID, { emit: async (e: never) => void events.push(e) } as never, ports());
	return events.map((e) => [e.kind, e.name, e.where, e.status, e.exitCode]);
}

beforeEach(() => {
	log = [];
	tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-cut-")));
	restoreHome = openTestHome(join(tmp, "home")).restore;
	settings = { ...DEFAULT_RUN_WORKSPACE_SETTINGS };
	setRunWorkspaceSource({
		global: () => settings,
		override: () => undefined,
		locations: () => [],
		record: () => {},
	});
});

afterEach(async () => {
	await setupLines();
	unbindRun(ID);
	setRunWorkspaceSource(null);
	restoreHome();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

describe("a turn's end in a worktree of a URL's shared copy", () => {
	const URL = "https://git.test/app";
	afterEach(() => vi.unstubAllEnvs());

	/** A thread's worktree of the copy PrismaLens keeps for a git URL, under "Remove unless changed". */
	async function ofUrl() {
		const config = join(tmp, "gitconfig");
		git(tmp, "config", "--file", config, `url.file://${tmp.replaceAll("\\", "/")}/.insteadOf`, "https://git.test/");
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		repo("app");
		settings = { ...settings, method: "worktree", retention: { kind: "remove-unless-changed" } };
		await bindRun(ID, {});
		const dir = runWorktreeDir(ID);
		await service.snapshot({ kind: "url", source: URL, defaultBranch: "main" }, dir, undefined, undefined, ID);
		return dir;
	}
	const commit = (dir: string) => {
		writeFileSync(join(dir, "committed.txt"), "mine\n");
		git(dir, "commit", "-q", "-am", "mine");
	};

	it("keeps the folder when the agent committed on a branch it made", async () => {
		const dir = await ofUrl();
		git(dir, "switch", "-q", "-c", "x");
		commit(dir);
		await releaseWorktreesIn(dir);
		expect(git(dir, "log", "--format=%s").split("\n")).toEqual(["mine", "init"]);
	});

	it("keeps the folder when the agent left that branch again", async () => {
		const dir = await ofUrl();
		const start = git(dir, "rev-parse", "HEAD");
		git(dir, "switch", "-q", "-c", "x");
		commit(dir);
		git(dir, "switch", "-q", "--detach", start);
		await releaseWorktreesIn(dir);
		expect(git(dir, "log", "--format=%s", "x").split("\n")).toEqual(["mine", "init"]);
	});

	it("removes the folder when every commit in it is upstream", async () => {
		const dir = await ofUrl();
		git(dir, "switch", "-q", "-c", "x");
		await releaseWorktreesIn(dir);
		expect(existsSync(dir)).toBe(false);
	});
});

describe.each(["worktree", "clone"] as const)("a turn killed in its %s", (method) => {
	beforeEach(() => {
		settings = { ...settings, method };
	});

	it("resumes in the same folder, with its edited, staged and new files and its commit", async () => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		mkdirSync(join(ws.cwd, "ignored"));
		writeFileSync(join(ws.cwd, "ignored", "cache"), "kept");
		kill();

		await startTurn(ws);

		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
		expect(readFileSync(join(ws.cwd, "ignored", "cache"), "utf8")).toBe("kept");
	});

	it("a second turn that is killed keeps the first turn's work and its own", async () => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		await endTurn(ws);
		await startTurn(ws);
		writeFileSync(join(ws.cwd, "new-two.txt"), "new in two\n");
		kill();

		await startTurn(ws);

		expect(seen(ws.cwd)).toEqual({
			...AFTER_ONE,
			status: [...AFTER_ONE.status, "?? new-two.txt"],
			files: [...AFTER_ONE.files.slice(0, 4), "new in two\n"],
		});
	});

	it("a thread with several repositories keeps the work in each", async () => {
		const ws = recorded([repo("web"), repo("api")]);
		await startTurn(ws);
		for (const r of ws.repos) work(r.dir, "one");
		kill();

		await startTurn(ws);

		expect(ws.repos.map((r) => seen(r.dir))).toEqual([AFTER_ONE, AFTER_ONE]);
	});
});

it("killed twice in a row, the work is still there", async () => {
	const ws = recorded([repo("app")]);
	await startTurn(ws);
	work(ws.cwd, "one");
	kill();
	await startTurn(ws);
	kill();

	await startTurn(ws);

	expect(seen(ws.cwd)).toEqual(AFTER_ONE);
});

it("a git command killed with it leaves index.lock: the folder is taken up, the lock left as it is", async () => {
	const ws = recorded([repo("app")]);
	await startTurn(ws);
	work(ws.cwd, "one");
	const lock = git(ws.cwd, "rev-parse", "--path-format=absolute", "--git-path", "index.lock");
	writeFileSync(lock, "half an index");
	setReady(ws.cwd, undefined);
	kill();

	await startTurn(ws);

	expect(seen(ws.cwd)).toEqual(AFTER_ONE);
	expect(readFileSync(lock, "utf8")).toBe("half an index");
	expect(facts(ws.cwd).ready).toBe(true);
});

describe("a setup command", () => {
	const both = (cmd: string) => ({ posix: cmd, windows: cmd });

	it("that failed has still ended: the work after it is taken up, and the setup is not run again", async () => {
		settings = { ...settings, setup: both("echo ran>>setup.log && exit 3") };
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		expect(await setupLines()).toEqual([["script_run", "Setup", "app", "failed", 3]]);
		work(ws.cwd, "one");
		kill();

		await startTurn(ws);

		expect(seen(ws.cwd)).toEqual({ ...AFTER_ONE, status: [...AFTER_ONE.status, "?? setup.log"] });
		expect(readFileSync(join(ws.cwd, "setup.log"), "utf8").trim()).toBe("ran");
		expect(await setupLines()).toEqual([]);
	});

	it("cut off with work in the folder keeps the folder, and the thread says the setup was stopped", async () => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		setReady(ws.cwd, false);
		kill();

		await startTurn(ws);

		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
		expect(await setupLines()).toEqual([["script_run", "Setup", "app", "aborted", null]]);
	});

	it("cut off with nothing in the folder makes it again and runs the setup to its end", async () => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		setReady(ws.cwd, false);
		kill();
		settings = { ...settings, setup: both("echo ran>setup.log") };

		await startTurn(ws);

		expect(readFileSync(join(ws.cwd, "setup.log"), "utf8").trim()).toBe("ran");
		expect(await setupLines()).toEqual([["script_run", "Setup", "app", "ok", 0]]);
	});

	it("cut off with a commit on the thread's own branch keeps that commit on the branch", async () => {
		settings = { ...settings, branch: "named" };
		const app = repo("app");
		const ws = recorded([app]);
		await startTurn(ws);
		writeFileSync(join(ws.cwd, "committed.txt"), "committed\n");
		git(ws.cwd, "commit", "-q", "-am", "mine");
		const commit = git(ws.cwd, "rev-parse", "HEAD");
		setReady(ws.cwd, false);
		kill();

		await startTurn(ws);

		expect(git(app.url, "rev-parse", `refs/heads/pl/${ID}`)).toBe(commit);
		expect([git(ws.cwd, "symbolic-ref", "--short", "HEAD"), git(ws.cwd, "rev-parse", "HEAD")]).toEqual([
			`pl/${ID}`,
			commit,
		]);
	});
});

describe("a folder an earlier version left mid-turn", () => {
	it("with work in it is taken up as it is, with no word about its setup", async () => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		setReady(ws.cwd, undefined);
		kill();

		await startTurn(ws);

		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
		expect(await setupLines()).toEqual([]);
	});

	it("whose facts were cut off half written is taken up with its work", async () => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		writeFileSync(sidecar(ws.cwd), '{"id": "pl-');
		kill();

		await startTurn(ws);

		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
	});

	it("that git can no longer read is never removed: the turn stops instead", async () => {
		const app = repo("app");
		const ws = recorded([app]);
		await startTurn(ws);
		writeFileSync(join(ws.cwd, "new-one.txt"), "new in one\n");
		setReady(ws.cwd, undefined);
		rmSync(join(app.url, ".git", "worktrees"), { recursive: true, force: true });
		kill();

		await expect(startTurn(ws)).rejects.toThrow("git rev-parse failed (exit 128)");

		expect(readFileSync(join(ws.cwd, "new-one.txt"), "utf8")).toBe("new in one\n");
	});
});

describe("a folder PrismaLens cannot take up", () => {
	const taken = (dir: string, why: string) => `The folder ${dir} can't be used: ${why}.`;

	it.each(["worktree", "clone"] as const)("with files and no repository stays, and the %s's turn says why it stopped", async (method) => {
		settings = { ...settings, method };
		const ws = recorded([repo("app")]);
		mkdirSync(ws.cwd, { recursive: true });
		writeFileSync(join(ws.cwd, "notes.txt"), "mine\n");

		await expect(startTurn(ws)).rejects.toThrow(taken(ws.cwd, "it holds changes"));

		expect(readdirSync(ws.cwd)).toEqual(["notes.txt"]);
		expect(readFileSync(join(ws.cwd, "notes.txt"), "utf8")).toBe("mine\n");
	});

	it("locked by someone else stays with its work and their lock, and the turn says why it stopped", async () => {
		const app = repo("app");
		const ws = recorded([app]);
		await startTurn(ws);
		work(ws.cwd, "one");
		git(app.url, "worktree", "unlock", ws.cwd);
		git(app.url, "worktree", "lock", "--reason", "theirs", ws.cwd);
		kill();

		await expect(startTurn(ws)).rejects.toThrow(taken(ws.cwd, "another program holds it"));

		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
		expect(git(app.url, "worktree", "list", "--porcelain")).toContain("locked theirs");
	});
});

describe("the app closed during a turn", () => {
	/** A whole turn of the thread, as the job runner starts it. */
	async function turn(ws: RunWorkspace, resume: Partial<NonNullable<InvestigationJobData["resume"]>>, signal: AbortSignal) {
		const row = { id: ID, status: "pending", harness: "opencode", model: "opencode/m", acpSessionId: "ses_1", workspace: JSON.stringify(ws) };
		return runInvestigationJob(
			{ id: `job-${ID}`, investigationId: ID, attempts: 1 },
			{
				threadId: ID,
				resume: { text: "go on", mode: "queue", restore: { status: "completed", completedAt: null, error: null }, ...resume },
			} as InvestigationJobData,
			{ emit: vi.fn(), streamDone: vi.fn(), signal } as never,
			{
				...ports(),
				findInvestigation: async () => row,
				updateStatus: async () => true,
				followUpStatus: async () => {},
				initLiveTurn: async () => {},
				settleFollowUp: async () => true,
				events: async () => [],
				recordHandoff: async () => {},
				recordSession: async () => {},
				recordUsage: async () => {},
				markAwaitingApproval: async () => {},
				newerRun: async () => null,
				agentRuntime: async () => ({ env: {}, note: null }),
				resolveHarness: async () => ({ selection: { runnable: true, harness: "opencode", auto: true } }),
			} as unknown as RunPorts,
		);
	}

	beforeEach(() => {
		const bin = join(tmp, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
		writeFileSync(join(bin, "opencode.cmd"), "@echo off\n");
		vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
		agent.turn.mockReset();
	});
	afterEach(() => vi.unstubAllEnvs());

	describe("a thread with no repository", () => {
		const scratch = () => join(runDirFor(ID), "unmapped");
		const runTurn = (cwd = scratch()) =>
			turn({ layout: "unmapped", cwd, repos: [] }, {}, new AbortController().signal);
		const lifeOf = { hasRun: async () => true };

		it("keeps the files its agent made for the next turn, a settle and the boot sweep", async () => {
			agent.turn.mockImplementationOnce(async ({ cwd }: { cwd: string }) => {
				writeFileSync(join(cwd, "plan.md"), "mine");
				return { runId: ID, report: null, error: null, failureKind: "none" };
			});
			await runTurn();
			const plan = () => readFileSync(join(scratch(), "plan.md"), "utf8");
			expect(plan()).toBe("mine");

			let next: string | undefined;
			agent.turn.mockImplementationOnce(async ({ cwd }: { cwd: string }) => {
				next = readFileSync(join(cwd, "plan.md"), "utf8");
				return { runId: ID, report: null, error: null, failureKind: "none" };
			});
			await runTurn();
			expect(next).toBe("mine");

			await releaseSettledWorkspace(ID);
			expect(plan()).toBe("mine");
			mkdirSync(join(runDirFor(ID), "home"), { recursive: true });
			expect(await sweepRunWorkspaces(lifeOf)).toBe(1);
			expect(existsSync(join(runDirFor(ID), "home"))).toBe(false);
			expect(plan()).toBe("mine");
			// Nothing left to clear: a kept file is not counted as swept at every boot.
			expect(await sweepRunWorkspaces(lifeOf)).toBe(0);
		});

		it("leaves no folder behind when its agent made no file", async () => {
			agent.turn.mockResolvedValueOnce({ runId: ID, report: null, error: null, failureKind: "none" });
			await runTurn();
			expect(existsSync(scratch())).toBe(false);
		});
	});

	it.each([
		["the agent's turn ending", { error: null, failureKind: "none" }, false],
		["the person's Stop", { error: "cancelled", failureKind: "cancelled" }, false],
		["a turn that failed", { error: "the agent exited", failureKind: "harness" }, true],
	])("under Always remove, %s decides whether the work stays", async (_how, outcome, stays) => {
		settings = { ...settings, retention: { kind: "always-remove" } };
		const ws = recorded([repo("app")]);
		agent.turn.mockImplementationOnce(async ({ cwd }: { cwd: string }) => {
			work(cwd, "one");
			return { runId: ID, report: null, ...outcome };
		});
		await turn(ws, {}, new AbortController().signal);
		expect(existsSync(join(ws.cwd, "new-one.txt"))).toBe(stays);
	});

	it("under Always remove, a turn that could not start leaves an earlier turn's work", async () => {
		settings = { ...settings, retention: { kind: "always-remove" } };
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		kill();
		agent.turn.mockRejectedValueOnce(new Error("no agent"));
		await turn(ws, {}, new AbortController().signal);
		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
	});

	it("settling a thread keeps its work under Always remove, as the settle summary says", async () => {
		settings = { ...settings, retention: { kind: "always-remove" } };
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		kill();
		await releaseSettledWorkspace(ID);
		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
	});

	it("the boot sweep keeps the work of a thread whose run folder it clears, under Always remove", async () => {
		settings = { ...settings, retention: { kind: "always-remove" } };
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		mkdirSync(join(runDirFor(ID), "home"), { recursive: true });
		kill();
		await sweepRunWorkspaces();
		expect(existsSync(join(runDirFor(ID), "home"))).toBe(false);
		expect(seen(ws.cwd)).toEqual(AFTER_ONE);
	});

	it.each([
		{ how: "Resume after a quit", restart: { by: "operator" } },
		{ how: "an update's restart", restart: { by: "auto" } },
	])("$how gives the agent this turn's work and the turn's before it", async ({ restart }) => {
		const ws = recorded([repo("app")]);
		await startTurn(ws);
		work(ws.cwd, "one");
		await endTurn(ws);
		const done = { runId: ID, report: null, error: null, failureKind: "none" };
		const app = new AbortController();
		agent.turn.mockImplementationOnce(async ({ cwd }: { cwd: string }) => {
			writeFileSync(join(cwd, "new-two.txt"), "new in two\n");
			app.abort(SHUTDOWN_REASON);
			return done;
		});
		await turn(ws, {}, app.signal);
		expect(facts(ws.cwd).keptAt).toBeUndefined();
		// The next start: nothing in memory, and its sweep passes the thread by.
		unbindRun(ID);
		await sweepRunWorkspaces({ isInterrupted: (id) => id === ID });
		let found: unknown;
		agent.turn.mockImplementationOnce(async ({ cwd }: { cwd: string }) => {
			found = seen(cwd);
			return done;
		});

		const at = "2026-12-24T01:00:00.000Z";
		await turn(
			ws,
			{ restart: { attempt: 1, stoppedAt: at, lastActivityAt: at, ...restart } as never },
			new AbortController().signal,
		);

		expect(found).toEqual({
			...AFTER_ONE,
			status: [...AFTER_ONE.status, "?? new-two.txt"],
			files: [...AFTER_ONE.files.slice(0, 4), "new in two\n"],
		});
	});
});
