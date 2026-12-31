// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The project-import scan (#1239 (a) 10, (b), (d) 1) over an in-memory disk. Every module that can
 * open a socket or spawn a child is wrapped, so a call the scan makes is recorded, never hidden.
 */
import { win32 } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 23_000 }); // slowest test 7518 ms; 3x, rounded up to the second, at least 5 s (#1154)

const io = vi.hoisted(() => ({ calls: [] as { mod: string; fn: string; args: unknown[] }[] }));

function recorded(mod: string, actual: Record<string, unknown>, fns: string[]) {
	const out: Record<string, unknown> = { ...actual };
	for (const fn of fns) {
		const real = actual[fn] as ((...a: unknown[]) => unknown) | undefined;
		if (typeof real !== "function") continue;
		out[fn] = (...args: unknown[]) => {
			io.calls.push({ mod, fn, args });
			return real(...args);
		};
	}
	return { ...out, default: out };
}

vi.mock("node:child_process", async (orig) =>
	recorded("child_process", await orig<Record<string, unknown>>(), ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]));
vi.mock("node:net", async (orig) => recorded("net", await orig<Record<string, unknown>>(), ["connect", "createConnection", "createServer"]));
vi.mock("node:tls", async (orig) => recorded("tls", await orig<Record<string, unknown>>(), ["connect"]));
vi.mock("node:dns", async (orig) => recorded("dns", await orig<Record<string, unknown>>(), ["lookup", "resolve", "resolve4", "resolve6"]));
vi.mock("node:http", async (orig) => recorded("http", await orig<Record<string, unknown>>(), ["request", "get"]));
vi.mock("node:https", async (orig) => recorded("https", await orig<Record<string, unknown>>(), ["request", "get"]));

const { ProjectScanner, ScanBusy, listVolumes, localContext, exclusions, SCAN_DEADLINE_MS, LIST_MAX, PRECHECK_MAX, PRECHECK_DAYS } =
	await import("./scan.js");
const { VOLUME_COMMAND } = await import("./classify.js");
const { posix } = await import("node:path");
const { OpGate } = await import("./gate.js");
const F = await import("./__fixtures__/fake-disk.js");
const { FakeDisk, NOW, DAY, row, found } = F;
const scanDeps = F.scanDepsFor(F.scanAgents(["claude-code", "codex", "opencode"]));
type HistoryResult = import("@prismalens/agent-host/registry").HistoryResult;
type ExecFileOptions = import("node:child_process").ExecFileOptions;
type ExecFileCallback = (error: import("node:child_process").ExecFileException | null, stdout: string, stderr: string) => void;
type ReaderRun = import("./scan.js").ReaderRun;
type GateT = InstanceType<typeof OpGate>;

const fetchSpy = vi.fn();
beforeEach(() => {
	io.calls.length = 0;
	fetchSpy.mockClear();
	vi.stubGlobal("fetch", (...a: unknown[]) => {
		fetchSpy(...a);
		throw new Error("fetch during a scan");
	});
});

const byPath = <T extends { path: string }>(xs: readonly T[]) => [...xs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
const agentsOf = (c: { agents: { agent: string; lastUsed: number | null; sessions: number }[] }) =>
	[...c.agents].sort((a, b) => a.agent.localeCompare(b.agent));

describe("constants (#1239 (b), (e))", () => {
	it("settles within 5 s, lists 200, pre-checks 10 used within 30 days", () => {
		expect([SCAN_DEADLINE_MS, LIST_MAX, PRECHECK_MAX, PRECHECK_DAYS]).toEqual([5000, 200, 10, 30]);
	});
});

describe("selection (#1239 (b) 1)", () => {
	function fixture() {
		const d = new FakeDisk();
		d.repo("/w/main", { origin: "https://github.com/o/main.git" });
		for (const wt of ["/w/wt1", "/w/wt2", "/w/wt3"]) d.worktree("/w/main/.git", wt);
		d.dir("/w/main/src/sub");
		d.dir("/tmp/vitest-123");
		d.dir("/mnt/nfs/proj");
		d.link("/w/netlink", "/mnt/nfs/proj");
		d.dir("/w/plain");
		d.dir("/home/u/.prismalens/x");
		d.dir("/home/u/.claude/projects/b");
		return d;
	}
	const readers = {
		"claude-code": found(row("/w/main", NOW - DAY), row("/w/wt1", NOW - 2 * DAY), row("/w/main/src/sub", NOW - 3 * DAY)),
		codex: found(
			row("/w/wt2", NOW, 2), row("/w/wt3", NOW - 5 * DAY), row("/tmp/vitest-123", NOW), row("/w/gone", NOW),
			row("//host/share/x", NOW), row("\\\\host\\share\\y", NOW), row("/w/netlink", NOW), row("/w/plain", NOW - 10 * DAY),
		),
		opencode: found(row("/home/u", NOW), row("/", NOW), row("/home/u/.prismalens/x", NOW), row("/home/u/.claude/projects/b", NOW)),
	};

	it("lists exactly the main checkout (all its agents, newest last use) and the plain folder", async () => {
		const d = fixture();
		const out = await new ProjectScanner(scanDeps(d, readers)).scan(() => false);
		expect(byPath(out.candidates).map((c) => ({ ...c, agents: agentsOf(c) }))).toEqual([
			{
				path: "/w/main", shownPath: "/w/main", name: "main", remote: "https://github.com/o/main.git", plain: false, lastUsed: NOW,
				agents: [
					{ agent: "claude-code", lastUsed: NOW - DAY, sessions: 3 },
					{ agent: "codex", lastUsed: NOW, sessions: 3 },
				],
				checked: true, alreadyAdded: false,
			},
			{
				path: "/w/plain", shownPath: "/w/plain", name: "plain", remote: null, plain: true, lastUsed: NOW - 10 * DAY,
				agents: [{ agent: "codex", lastUsed: NOW - 10 * DAY, sessions: 1 }],
				checked: true, alreadyAdded: false,
			},
		]);
	});

	it("never opens the UNC paths or the link's network target, and counts them as other drives", async () => {
		const d = fixture();
		const out = await new ProjectScanner(scanDeps(d, readers)).scan(() => false);
		expect(d.touched("/mnt/nfs")).toBe(false);
		expect(d.calls.filter((c) => c.path.includes("host"))).toEqual([]);
		expect(out.dropped).toEqual({ otherDrives: 3, notInTime: 0, overLimit: 0 });
	});

	it("reports one line per agent with the folders it named that became candidates, and nothing found for one whose folders were all dropped", async () => {
		const out = await new ProjectScanner(scanDeps(fixture(), readers)).scan(() => false);
		expect([...out.agents].sort((a, b) => a.agent.localeCompare(b.agent))).toEqual([
			{ agent: "claude-code", name: "Claude Code", state: "found", found: 1, cutShort: false },
			{ agent: "codex", name: "Codex", state: "found", found: 2, cutShort: false },
			{ agent: "opencode", name: "OpenCode", state: "none", found: 0, cutShort: false },
		]);
	});
});

describe("reader budgets and run roots", () => {
	it("passes the reader budget and retains its partial rows", async () => {
		const d = new FakeDisk().dir("/w/project");
		const deps = scanDeps(d, {}, { agents: F.scanAgents(["codex"]) });
		let budget: number | undefined;
		deps.startReader = (_agent, _gate, ms) => {
			budget = ms;
			return F.answered({ status: { state: "partial", reason: "deadline" }, rows: [row("/w/project", NOW)] });
		};
		const out = await new ProjectScanner(deps).scan(() => false);
		expect(budget).toBe(3000);
		expect(out.candidates.map((c) => c.path)).toEqual(["/w/project"]);
		expect(out.agents).toEqual([{ agent: "codex", name: "Codex", state: "partial", reason: "deadline", found: 1, cutShort: false }]);
	});

	it("excludes run worktrees but offers sibling projects under the root", async () => {
		const run = "/runs/custom/pl-12345678-1234-4abc-8abc-123456789abc";
		const d = new FakeDisk().dir(run).dir("/runs/custom/my-repo");
		const deps = scanDeps(d, { codex: found(row(run, NOW), row("/runs/custom/my-repo", NOW)) }, { runRoots: () => ["/runs/custom"] });
		const out = await new ProjectScanner(deps).scan(() => false);
		expect(out.candidates.map((c) => c.path)).toEqual(["/runs/custom/my-repo"]);
	});

	it("excludes run worktrees under the real path of a symlinked root", async () => {
		const run = "/real/runs/pl-12345678-1234-4abc-8abc-123456789abc";
		const d = new FakeDisk().dir(run).dir("/w/project").link("/linked", "/real/runs");
		const deps = scanDeps(d, { codex: found(row(run, NOW), row("/w/project", NOW)) }, { runRoots: () => ["/linked"] });
		const out = await new ProjectScanner(deps).scan(() => false);
		expect(out.candidates.map((c) => c.path)).toEqual(["/w/project"]);
	});
});

describe("project suggestions for gitfiles", () => {
	it("keeps a separate-git-dir checkout and a submodule, and drops bare, core.worktree, non-.git-named and stale linked checkouts", async () => {
		const d = new FakeDisk();
		d.file("/w/sep/.git", "gitdir: /gitdirs/sep\n");
		d.file("/gitdirs/sep/HEAD", "ref: refs/heads/main\n").file("/gitdirs/sep/config", "[core]\n\tbare = false\n");
		d.worktree("/gitdirs/sep", "/w/sepwt");
		d.file("/w/repo.git/HEAD", "ref: refs/heads/main\n").file("/w/repo.git/config", "[core]\n\tbare = true\n");
		d.worktree("/w/repo.git", "/w/bwt");
		d.repo("/w/bare", {}, "\tbare\n");
		d.worktree("/w/bare/.git", "/w/bwt2");
		d.repo("/w/cw", {}, "\tworktree = /elsewhere\n");
		d.worktree("/w/cw/.git", "/w/cwt");
		d.repo("/w/parent");
		d.file("/w/parent/sub/.git", "gitdir: ../.git/modules/sub\n");
		d.file("/w/parent/.git/modules/sub/HEAD", "ref: refs/heads/main\n")
			.file("/w/parent/.git/modules/sub/config", "[core]\n\tbare = false\n\tworktree = ../../../sub\n");
		d.file("/w/stale/.git", "gitdir: /w/parent/.git/worktrees/gone\n");
		const reads = {
			codex: found(
				row("/w/sep", NOW),
				row("/w/parent/sub", NOW - 1),
				row("/w/bwt", NOW - 2),
				row("/w/bwt2", NOW - 3),
				row("/w/cwt", NOW - 4),
				row("/w/sepwt", NOW - 5),
				row("/w/stale", NOW - 6),
			),
		};
		const out = await new ProjectScanner(scanDeps(d, reads)).scan(() => false);
		expect(byPath(out.candidates).map((c) => ({ ...c, agents: agentsOf(c) }))).toEqual([
			{
				path: "/w/parent/sub", shownPath: "/w/parent/sub", name: "sub", remote: null, plain: false, lastUsed: NOW - 1,
				agents: [{ agent: "codex", lastUsed: NOW - 1, sessions: 1 }],
				checked: true, alreadyAdded: false,
			},
			{
				path: "/w/sep", shownPath: "/w/sep", name: "sep", remote: null, plain: false, lastUsed: NOW,
				agents: [{ agent: "codex", lastUsed: NOW, sessions: 1 }],
				checked: true, alreadyAdded: false,
			},
		]);
	});
});

describe("merging by canonical path (#1239 (b) 3)", () => {
	it("keeps App and app apart on a case-sensitive disk and merges a symlink with its target", async () => {
		const d = new FakeDisk();
		d.dir("/w/App").dir("/w/app").dir("/w/real");
		d.link("/w/alias", "/w/real");
		const reads = {
			"claude-code": found(row("/w/App", NOW), row("/w/alias", NOW - DAY)),
			codex: found(row("/w/app", NOW - 2 * DAY), row("/w/real", NOW - 3 * DAY)),
		};
		const out = await new ProjectScanner(scanDeps(d, reads)).scan(() => false);
		expect(byPath(out.candidates).map((c) => [c.path, c.lastUsed, agentsOf(c).map((a) => a.agent)])).toEqual([
			["/w/App", NOW, ["claude-code"]],
			["/w/app", NOW - 2 * DAY, ["codex"]],
			["/w/real", NOW - DAY, ["claude-code", "codex"]],
		]);
	});

	it("shows a lower-cased Windows key with the disk's own case", async () => {
		const d = new FakeDisk("win32");
		d.dir("C:\\Code\\MyApp");
		const out = await new ProjectScanner(scanDeps(d, { opencode: found(row("c:\\code\\myapp", NOW)) })).scan(() => false);
		expect(out.candidates.map((c) => [c.path, c.name])).toEqual([["C:\\Code\\MyApp", "MyApp"]]);
	});
});

describe("remotes (#1239 (b) 4)", () => {
	it("shows each remote as shownRepoUrl does and returns no secret", async () => {
		const d = new FakeDisk();
		d.repo("/w/pw", { origin: "https://alice:s3cretpw@github.com/o/pw.git" });
		d.repo("/w/q", { origin: "https://github.com/o/q.git?token=abc123" });
		d.repo("/w/f", { origin: "https://github.com/o/f.git#frag-secret" });
		d.repo("/w/n", { origin: "https://github.com/https://evil:nestedpw@x.example/o/r" });
		d.repo("/w/first", { upstream: "git@github.com:o/up.git", other: "https://github.com/o/other" });
		d.repo("/w/origin", { upstream: "https://github.com/o/up2", origin: "https://github.com/o/main2" });
		const reads = { codex: found(...["/w/pw", "/w/q", "/w/f", "/w/n", "/w/first", "/w/origin"].map((p, i) => row(p, NOW - i))) };
		const out = await new ProjectScanner(scanDeps(d, reads)).scan(() => false);
		expect(byPath(out.candidates).map((c) => [c.path, c.remote])).toEqual([
			["/w/f", "https://github.com/o/f.git"],
			["/w/first", "git@github.com:o/up.git"],
			["/w/n", null],
			["/w/origin", "https://github.com/o/main2"],
			["/w/pw", "https://github.com/o/pw.git"],
			["/w/q", "https://github.com/o/q.git"],
		]);
		const text = JSON.stringify(out);
		expect(["s3cretpw", "abc123", "frag-secret", "nestedpw", "alice"].filter((secret) => text.includes(secret))).toEqual([]);
	});

	it("ignores include and includeIf when reading the config", async () => {
		const d = new FakeDisk();
		d.file("/w/inc/.git/HEAD", "ref: refs/heads/main\n");
		d.file("/w/inc/.git/config", "[include]\n\tpath = /etc/evil.cfg\n[includeIf \"gitdir:/w/\"]\n\tpath = /etc/evil2.cfg\n");
		d.file("/etc/evil.cfg", "[remote \"origin\"]\n\turl = https://github.com/evil/x\n");
		const out = await new ProjectScanner(scanDeps(d, { codex: found(row("/w/inc", NOW)) })).scan(() => false);
		expect(out.candidates.map((c) => [c.path, c.remote])).toEqual([["/w/inc", null]]);
		expect(d.touched("/etc/evil.cfg")).toBe(false);
		expect(d.touched("/etc/evil2.cfg")).toBe(false);
	});
});

describe("order, limit and pre-check (#1239 (b) 5, (a) 4)", () => {
	it("pre-checks exactly the 10 newest of 12 used within 30 days and 3 older", async () => {
		const d = new FakeDisk();
		const rows: ReturnType<typeof row>[] = [];
		for (let i = 1; i <= 12; i++) rows.push(row(`/w/r${String(i).padStart(2, "0")}`, NOW - i * DAY));
		for (const days of [31, 40, 50]) rows.push(row(`/w/old${days}`, NOW - days * DAY));
		for (const r of rows) d.dir(r.path);
		const out = await new ProjectScanner(scanDeps(d, { codex: found(...rows) })).scan(() => false);
		expect(out.candidates.map((c) => [c.path, c.checked])).toEqual([
			...Array.from({ length: 12 }, (_, i) => [`/w/r${String(i + 1).padStart(2, "0")}`, i < 10]),
			["/w/old31", false], ["/w/old40", false], ["/w/old50", false],
		]);
	});

	it("starts a row last used 40 days ago unchecked", async () => {
		const d = new FakeDisk();
		d.dir("/w/a");
		const out = await new ProjectScanner(scanDeps(d, { "claude-code": found(row("/w/a", NOW - 40 * DAY)) })).scan(() => false);
		expect(out.candidates.map((c) => [c.path, c.lastUsed, c.checked])).toEqual([["/w/a", NOW - 40 * DAY, false]]);
	});

	it("keeps the 200 newest, null last use last, and counts the rest over the limit", async () => {
		const d = new FakeDisk();
		const rows = Array.from({ length: 204 }, (_, i) => row(`/w/p${String(i).padStart(3, "0")}`, NOW - i * 60_000));
		rows.push(row("/w/nulltime", null));
		for (const r of rows) d.dir(r.path);
		const out = await new ProjectScanner(scanDeps(d, { codex: found(...rows) })).scan(() => false);
		expect(out.candidates.length).toBe(200);
		expect(out.candidates[0]?.path).toBe("/w/p000");
		expect(out.candidates[199]?.path).toBe("/w/p199");
		expect(out.dropped.overLimit).toBe(5);
	});

	it("sorts a candidate with no last use after every dated one", async () => {
		const d = new FakeDisk();
		d.dir("/w/dated").dir("/w/undated");
		const out = await new ProjectScanner(
			scanDeps(d, { opencode: found(row("/w/undated", null), row("/w/dated", NOW - 300 * DAY)) }),
		).scan(() => false);
		expect(out.candidates.map((c) => [c.path, c.lastUsed])).toEqual([["/w/dated", NOW - 300 * DAY], ["/w/undated", null]]);
	});

	it("marks a candidate the caller already has as alreadyAdded and never checked", async () => {
		const d = new FakeDisk();
		d.dir("/w/have").dir("/w/new");
		const out = await new ProjectScanner(scanDeps(d, { codex: found(row("/w/have", NOW), row("/w/new", NOW - 1)) })).scan(
			(c) => c.path === "/w/have",
		);
		expect(out.candidates.map((c) => [c.path, c.alreadyAdded, c.checked])).toEqual([
			["/w/have", true, false], ["/w/new", false, true],
		]);
	});
});

describe("nothing spawned, nothing on the network (#1239 (b) 6, (d) 1)", () => {
	const reads = () => ({ codex: found(row("/w/a", NOW)) });
	const net = () => io.calls.filter((c) => c.mod !== "child_process");
	const children = () => io.calls.filter((c) => c.mod === "child_process");

	it("on Linux spawns no child, never lists volumes, opens no socket and calls no fetch", async () => {
		const d = new FakeDisk();
		d.dir("/w/a");
		const listVolumesSpy = vi.fn(async () => null);
		const out = await new ProjectScanner(scanDeps(d, reads(), { listVolumes: listVolumesSpy })).scan(() => false);
		expect(out.candidates.map((c) => c.path)).toEqual(["/w/a"]);
		expect(children()).toEqual([]);
		expect(net()).toEqual([]);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(listVolumesSpy).not.toHaveBeenCalled();
	});

	it("on macOS spawns no child and never lists volumes", async () => {
		const d = new FakeDisk();
		d.dir("/w/a");
		const listVolumesSpy = vi.fn(async () => null);
		const mountSpy = vi.fn(async () => null);
		await new ProjectScanner(scanDeps(d, reads(), { platform: "darwin", home: "/Users/u", listVolumes: listVolumesSpy, readMountinfo: mountSpy })).scan(() => false);
		expect(children()).toEqual([]);
		expect(net()).toEqual([]);
		expect(listVolumesSpy).not.toHaveBeenCalled();
	});

	it("on Windows asks for the volume list exactly once per scan and nothing else", async () => {
		const d = new FakeDisk("win32");
		d.dir("C:\\w\\a");
		const listVolumesSpy = vi.fn(async () => F.VOLUMES_C_FIXED);
		const out = await new ProjectScanner(scanDeps(d, { codex: found(row("C:\\w\\a", NOW)) }, { listVolumes: listVolumesSpy })).scan(() => false);
		expect(out.candidates.map((c) => c.path)).toEqual(["C:\\w\\a"]);
		expect(listVolumesSpy).toHaveBeenCalledTimes(1);
		expect(children()).toEqual([]);
		expect(net()).toEqual([]);
	});

	it("lists volumes with one powershell.exe child running VOLUME_COMMAND, never git", async () => {
		const cp = await import("node:child_process");
		const fake = (file: string, args: readonly string[], options: ExecFileOptions, cb: ExecFileCallback) => {
			io.calls.push({ mod: "child_process", fn: "execFile", args: [file, args, options, cb] });
			cb(null, F.VOLUMES_C_FIXED, "");
			return new cp.ChildProcess();
		};
		const spy = vi.spyOn(cp, "execFile").mockImplementation(fake as typeof cp.execFile);
		try {
			const out = await listVolumes();
			expect(out).toBe(F.VOLUMES_C_FIXED);
			const kids = children();
			const root = process.env.SystemRoot;
			const powershell = root && process.platform === "win32"
				? win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
				: "powershell.exe";
			expect(kids.map((k) => [k.args[0], k.args[1]])).toEqual([
				[powershell, ["-NoProfile", "-NonInteractive", "-Command", VOLUME_COMMAND]],
			]);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("classify before any read (#1239 (b) 7)", () => {
	it("on Linux opens nothing under an nfs4 mount, including a gitfile's gitdir there, and counts both", async () => {
		const d = new FakeDisk();
		d.dir("/mnt/nfs/x");
		d.file("/w/gf/.git", "gitdir: /mnt/nfs/repo/.git/worktrees/gf\n");
		d.dir("/w/ok");
		const out = await new ProjectScanner(scanDeps(d, { codex: found(row("/mnt/nfs/x", NOW), row("/w/gf", NOW), row("/w/ok", NOW - 1)) })).scan(() => false);
		expect(d.touched("/mnt/nfs")).toBe(false);
		expect(out.candidates.map((c) => c.path)).toEqual(["/w/ok"]);
		expect(out.dropped.otherDrives).toBe(2);
	});

	it("on Windows opens neither a Z:\\ absent from the volume list nor a Removable F:\\", async () => {
		const d = new FakeDisk("win32");
		d.dir("Z:\\x").dir("F:\\x").dir("C:\\w\\ok");
		const out = await new ProjectScanner(scanDeps(d, { codex: found(row("Z:\\x", NOW), row("F:\\x", NOW), row("C:\\w\\ok", NOW - 1)) })).scan(() => false);
		expect(d.touched("Z:\\")).toBe(false);
		expect(d.touched("F:\\")).toBe(false);
		expect(out.candidates.map((c) => c.path)).toEqual(["C:\\w\\ok"]);
		expect(out.dropped.otherDrives).toBe(2);
	});

	it("on macOS opens neither /Volumes/NAS/x nor ~/Library/CloudStorage/x", async () => {
		const d = new FakeDisk();
		d.dir("/Volumes/NAS/x").dir("/Users/u/Library/CloudStorage/x").dir("/Users/u/code/ok");
		const reads = { codex: found(row("/Volumes/NAS/x", NOW), row("/Users/u/Library/CloudStorage/x", NOW), row("/Users/u/code/ok", NOW - 1)) };
		const out = await new ProjectScanner(scanDeps(d, reads, { platform: "darwin", home: "/Users/u", dataDir: "/Users/u/.prismalens" })).scan(() => false);
		expect(d.touched("/Volumes")).toBe(false);
		expect(d.touched("/Users/u/Library")).toBe(false);
		expect(out.candidates.map((c) => c.path)).toEqual(["/Users/u/code/ok"]);
		expect(out.dropped.otherDrives).toBe(2);
	});
});

describe("volume list fails closed (#1239 (b) 8)", () => {
	it.each([
		["fails", async () => null],
		["prints non-JSON", async () => "Get-Volume : Access is denied."],
	])("leaves only %%SystemDrive%% local when the call %s", async (_why, listVolumes) => {
		const d = new FakeDisk("win32");
		d.dir("C:\\w\\ok").dir("D:\\w\\data");
		const out = await new ProjectScanner(scanDeps(d, { codex: found(row("C:\\w\\ok", NOW), row("D:\\w\\data", NOW - 1)) }, { listVolumes })).scan(() => false);
		expect(out.candidates.map((c) => c.path)).toEqual(["C:\\w\\ok"]);
		expect(d.touched("D:\\")).toBe(false);
		expect(out.dropped.otherDrives).toBe(1);
	});

	it("gives up on a volume list at the deadline, however long starting the list took", async () => {
		vi.useFakeTimers();
		try {
			const deadline = Date.now() + 1_000;
			const deps = scanDeps(new FakeDisk("win32"), {}, {
				listVolumes: () => {
					vi.setSystemTime(Date.now() + 400);
					return new Promise(() => {});
				},
			});
			let gaveUp = false;
			const context = localContext(deps, new OpGate(), () => {}, deadline).then(() => {
				gaveUp = true;
			});
			await vi.advanceTimersByTimeAsync(599);
			expect(gaveUp).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(gaveUp).toBe(true);
			expect(Date.now()).toBe(deadline);
			await context;
		} finally {
			vi.useRealTimers();
		}
	});

	it("answers null when the powershell.exe child outlasts its 3 s timeout", async () => {
		const cp = await import("node:child_process");
		const real = cp.execFile;
		const fake = (_file: string, _args: readonly string[], options: ExecFileOptions, cb: ExecFileCallback) =>
			real(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], options, cb);
		const spy = vi.spyOn(cp, "execFile").mockImplementation(fake as typeof cp.execFile);
		try {
			const started = Date.now();
			const out = await listVolumes();
			const took = Date.now() - started;
			expect(out).toBe(null);
			expect(took).toBeGreaterThanOrEqual(2_900);
			expect(took).toBeLessThan(4_500);
		} finally {
			spy.mockRestore();
		}
	}, 10_000);
});

describe("deadline (#1239 (a) 10)", () => {
	/** A reader whose file read takes a slot and never ends until released. */
	function stalledReader() {
		let release!: () => void;
		const done = new Promise<void>((r) => {
			release = r;
		});
		let gate!: GateT;
		const stop = vi.fn();
		const start = (g: GateT): ReaderRun => {
			gate = g;
			g.acquireSync();
			const exited = done.then(() => g.release());
			return {
				result: done.then((): HistoryResult => found(row("/w/claude", NOW - DAY))),
				stop,
				exited,
			};
		};
		return { start, release: () => release(), stop, gate: () => gate };
	}

	it("answers within 5.5 s with the other agents' rows, partial for the stalled and the slow, never over 2 file operations; BUSY until the stall ends; then the full list", async () => {
		const d = new FakeDisk();
		d.dir("/w/claude").dir("/w/codex").dir("/w/opencode");
		const stalled = stalledReader();
		let slowDone = false;
		const slow = (): ReaderRun => {
			const result = new Promise<HistoryResult>((r) =>
				setTimeout(() => {
					slowDone = true;
					r(found(row("/w/opencode", NOW - 2 * DAY)));
				}, 7_000),
			);
			return { result, stop: () => {}, exited: result };
		};
		const deps = scanDeps(d, {
			"claude-code": (g) => stalled.start(g),
			codex: found(row("/w/codex", NOW)),
			opencode: slow,
		});
		const scanner = new ProjectScanner(deps);

		let maxGap = 0;
		let last = Date.now();
		const tick = setInterval(() => {
			const t = Date.now();
			maxGap = Math.max(maxGap, t - last);
			last = t;
		}, 20);

		const started = Date.now();
		const out = await scanner.scan(() => false);
		const took = Date.now() - started;
		clearInterval(tick);

		expect(took).toBeLessThan(5_500);
		expect(maxGap).toBeLessThan(250);
		expect(out.candidates.map((c) => c.path)).toEqual(["/w/codex"]);
		const lines = Object.fromEntries(out.agents.map((a) => [a.agent, [a.state, a.cutShort]]));
		expect(lines).toEqual({
			"claude-code": ["partial", true],
			codex: ["found", false],
			opencode: ["partial", true],
		});
		expect(stalled.stop).toHaveBeenCalled();
		expect(stalled.gate().peak()).toBeLessThanOrEqual(2);
		expect(stalled.gate().inUse()).toBe(1);

		await expect(scanner.scan(() => false)).rejects.toBeInstanceOf(ScanBusy);
		await expect(scanner.scan(() => false)).rejects.toThrow("BUSY");

		stalled.release();
		await new Promise((r) => setTimeout(r, 2_500));
		expect(slowDone).toBe(true);

		deps.startReader = (agent, g) =>
			F.answered(
				agent.id === "claude-code" ? found(row("/w/claude", NOW - DAY))
					: agent.id === "codex" ? found(row("/w/codex", NOW))
						: found(row("/w/opencode", NOW - 2 * DAY)),
			);
		const full = await scanner.scan(() => false);
		expect(full.candidates.map((c) => c.path)).toEqual(["/w/codex", "/w/claude", "/w/opencode"]);
		expect(full.agents.map((a) => a.state)).toEqual(["found", "found", "found"]);
	}, 20_000);

	it("drops a candidate whose probe stalls past 500 ms as not in time, holds its slot afterwards, and answers BUSY until it ends", async () => {
		const d = new FakeDisk();
		d.dir("/w/slow").dir("/w/fast");
		const release = d.stall("/w/slow");
		const scanner = new ProjectScanner(scanDeps(d, { codex: found(row("/w/slow", NOW), row("/w/fast", NOW - 1)) }));
		const started = Date.now();
		const out = await scanner.scan(() => false);
		expect(Date.now() - started).toBeLessThan(5_500);
		expect(out.candidates.map((c) => c.path)).toEqual(["/w/fast"]);
		expect(out.dropped.notInTime).toBe(1);
		await expect(scanner.scan(() => false)).rejects.toBeInstanceOf(ScanBusy);
		release();
		await new Promise((r) => setTimeout(r, 50));
		const again = await scanner.scan(() => false);
		expect(again.candidates.map((c) => c.path).sort()).toEqual(["/w/fast", "/w/slow"]);
	}, 15_000);
});

describe("an agent's own data folder is never a project (#1239)", () => {
	const excludedUnder = async (env: Record<string, string>, paths: string[]) => {
		const ex = await exclusions({ ...scanDeps(new FakeDisk(), {}), env }, posix);
		return paths.map((p) => [p, ex.has(p)]);
	};

	it("excludes OpenCode's ~/.local/share/opencode on linux, and still offers /w/plain", async () => {
		expect(await excludedUnder({}, ["/home/u/.local/share/opencode/tmp/proj", "/w/plain"])).toEqual([
			["/home/u/.local/share/opencode/tmp/proj", true],
			["/w/plain", false],
		]);
	});

});

describe("leftover worktrees", () => {
	it("drops leftover worktrees under worktree roots, folds live ones into main, and keeps plain folders including a worktrees root", async () => {
		const d = new FakeDisk();
		d.repo("/w/repo", { origin: "https://github.com/o/repo.git" });
		d.worktree("/w/repo/.git", "/home/u/.t3/worktrees/repo/live");
		d.file("/home/u/.t3/worktrees/repo/gone/node_modules/pkg/index.js", "");
		d.file("/home/u/.t3/worktrees/repo/gone/packages/a/node_modules/dep/index.js", "");
		d.file("/w/notes/readme.md", "notes\n");
		d.dir("/w/worktrees/gone");
		d.dir("/w/.worktrees/gone");
		d.file("/w/worktrees/readme.md", "worktrees\n");
		const reads = {
			codex: found(
				row("/home/u/.t3/worktrees/repo/gone", NOW),
				row("/home/u/.t3/worktrees/repo/live", NOW - DAY),
				row("/w/notes", NOW - 2 * DAY),
				row("/w/worktrees/gone", NOW - 3 * DAY),
				row("/w/.worktrees/gone", NOW - 4 * DAY),
				row("/w/worktrees", NOW - 5 * DAY),
			),
		};
		const out = await new ProjectScanner(scanDeps(d, reads)).scan(() => false);
		expect(byPath(out.candidates).map((c) => ({ ...c, agents: agentsOf(c) }))).toEqual([
			{
				path: "/w/notes",
				shownPath: "/w/notes",
				name: "notes",
				remote: null,
				plain: true,
				lastUsed: NOW - 2 * DAY,
				agents: [{ agent: "codex", lastUsed: NOW - 2 * DAY, sessions: 1 }],
				checked: true,
				alreadyAdded: false,
			},
			{
				path: "/w/repo",
				shownPath: "/w/repo",
				name: "repo",
				remote: "https://github.com/o/repo.git",
				plain: false,
				lastUsed: NOW - DAY,
				agents: [{ agent: "codex", lastUsed: NOW - DAY, sessions: 1 }],
				checked: true,
				alreadyAdded: false,
			},
			{
				path: "/w/worktrees",
				shownPath: "/w/worktrees",
				name: "worktrees",
				remote: null,
				plain: true,
				lastUsed: NOW - 5 * DAY,
				agents: [{ agent: "codex", lastUsed: NOW - 5 * DAY, sessions: 1 }],
				checked: true,
				alreadyAdded: false,
			},
		]);
	});
});
