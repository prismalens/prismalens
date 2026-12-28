// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { AccessLevel, HarnessId } from "@prismalens/wire/config/harness";
import { type CanonicalEvent, CanonicalEventSchema, type ThreadJobData, type RunWorkspace } from "@prismalens/wire";
import { type conductRun, prismalensLaunchPolicy } from "../../agents/engine/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readReceipt, writeReceipt } from "./harness-receipt.js";
import { setOutsidePorts } from "../../transport/tool-clients/outside-ports.js";
import { changeAgentProgram } from "../../agents/harness/agent-use.js";
import { RepoSourceService, type Snapshot } from "../../agents/harness/repo-source.service.js";
import type { EventFilter, RunRepo, RepoRef, RunPorts } from "./run-ports.js";

vi.setConfig({ testTimeout: 9_000 }); // slowest test 2859 ms; 3x, rounded up to the second, at least 5 s (#1154)

const mocks = vi.hoisted(() => ({ conductRun: vi.fn(), logged: [] as unknown[][] }));
const SYSTEM_PATH = process.env.PATH ?? "";

vi.mock("../../agents/engine/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../agents/engine/index.js")>();
	return {
		...actual,
		conductRun: mocks.conductRun,
	};
});

vi.mock("../../host/logger/index.js", () => ({
	Logger: vi.fn(function MockLogger() {
		const record = (...args: unknown[]) => void mocks.logged.push(args);
		return { info: vi.fn(record), error: vi.fn(record), warn: vi.fn(record), debug: vi.fn(record) };
	}),
	enrichContext: vi.fn(),
}));

vi.mock("../../host/logger/integrations/standalone/index.js", () => ({
	runWithWideEvent: (_name: string, fn: () => unknown) => fn(),
}));


const PUBLIC_CREDENTIAL = { source: "none" as const, label: "public", via: "none" };

/** A `snapshotWith` double from what the clone returns; the credential is always public, and a clone into `dest` leaves it on disk as the real one does. */
function cloneAs(
	fn: (ref: RepoRef, dest: string, signal?: AbortSignal, at?: string) => Promise<Snapshot>,
) {
	return vi.fn(async (ref: RepoRef, dest: string, signal?: AbortSignal, at?: string) => {
		const snap = await fn(ref, dest, signal, at);
		if (snap.path === dest) mkdirSync(dest, { recursive: true });
		return { snap, credential: PUBLIC_CREDENTIAL };
	});
}

const {
	logWorkspaceSetup,
	resolveWorkspace,
	rebuildWorkspace,
	runDirFor,
	writeHandoffTranscript,
	default: runThreadJob,
} = await import("./thread-run.js");
const { releaseWorktreesIn, runWorktreeDir, setRunWorkspaceSource } = await import("../../agents/harness/run-worktree.js");
const { DEFAULT_RUN_WORKSPACE_SETTINGS } = await import("@prismalens/wire");

// These cases read Remove unless changed, the default before #925's ruling made it keep-until-resolved.
beforeEach(() =>
	setRunWorkspaceSource({
		global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } }),
		override: () => undefined,
		locations: () => [],
		record: () => {},
	}),
);
afterEach(() => setRunWorkspaceSource(null));

/** A `RunPorts` double covering exactly what the job makes. */
function fakePorts(overrides: Partial<RunPorts> = {}): RunPorts {
	return {
		findThread: vi.fn(async () => ({ id: "inv-1", status: "running", harness: null, model: null, acpSessionId: null, workspace: null })),
		updateStatus: vi.fn(async () => true),
		signed: vi.fn(async (_id: string, event: CanonicalEvent) => event),
		appendEvents: vi.fn(async (_id: string, _events: CanonicalEvent[]) => {}),
		clearEvents: vi.fn(async () => {}),
		followUpStatus: vi.fn(async () => {}),
		initLiveTurn: vi.fn(async () => {}),
		settleFollowUp: vi.fn(async () => true),
		lastEventSeq: vi.fn(async () => -1),
		events: vi.fn(async () => []),
		recordHandoff: vi.fn(async () => {}),
		recordSession: vi.fn(async () => {}),
		recordUsage: vi.fn(async () => {}),
		markAwaitingApproval: vi.fn(async () => {}),
		newerRun: vi.fn(async () => null),
		writeResult: vi.fn(async () => true),
		agentRuntime: vi.fn(async (_id: HarnessId) => ({ env: {}, note: null })),
		resolveHarness: vi.fn(async () => ({
			selection: { runnable: true as const, harness: "opencode" as const, auto: true },
		})),
		snapshotWith: cloneAs(async () => ({ path: "/app-data/repos/clone", head: "abc123def456", branch: "main" as const })),
		...overrides,
	};
}

/** A thread job's own repositories, the only list a non-scheduled run checks out. */
function threadWith(repos: RunRepo[]): NonNullable<ThreadJobData["thread"]> {
	return { subject: "none", repositoryId: null, name: null, repos, byAgent: false };
}

describe("resolveWorkspace (per-thread harness cwd)", () => {
	function minimalData(overrides: Partial<ThreadJobData> = {}): ThreadJobData {
		return { threadId: "inv-1", ...overrides };
	}

	it("no linked repo: an UNMAPPED scratch dir under the app-data dir, and it exists on disk", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-appdata-"));
		openTestHome(tmp);
		try {
			const ports = fakePorts();
			const ws = await resolveWorkspace(minimalData(), ports);

			expect(ws.layout).toBe("unmapped");
			expect(ws.cwd).toBe(join(tmp, "state", "runs", "inv-1", "unmapped"));
			expect(existsSync(ws.cwd)).toBe(true);
			expect(ws.note).toBe("Ran without code: this run has no repository.");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("a linked repo: snapshotWith gets sourceKind/url/connectionId/defaultBranch and a dest in the run workspace location (#925), cwd is the snapshot path plus subPath, and the note names the commit", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-appdata-"));
		openTestHome(tmp);
		try {
			const snapshot = cloneAs(async (_src: unknown, dest: string) => {
				mkdirSync(join(dest, "services", "api"), { recursive: true });
				return { path: dest, head: "abc123def456789", branch: "main" as const };
			});
			const repos: RunRepo[] = [
					{
						sourceKind: "url" as const,
						url: "https://github.com/acme/api-gateway",
						defaultBranch: "main",
						subPath: "services/api",
						connectionId: "conn-1",
					},
				];
			const ports = fakePorts({
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(snapshot).toHaveBeenCalledWith(
				{
					sourceKind: "url",
					url: "https://github.com/acme/api-gateway",
					connectionId: "conn-1",
					defaultBranch: "main",
				},
				join(tmp, "worktrees", "pl-inv-1"),
				expect.any(AbortSignal),
				undefined,
				"inv-1",
				expect.any(Function),
			);
			expect(ws.layout).toBe("single");
			expect(ws.cwd).toBe(join(tmp, "worktrees", "pl-inv-1", "services", "api"));
			expect(ws.note).toContain("https://github.com/acme/api-gateway");
			expect(ws.note).toContain("abc123def456");
			expect(mocks.logged).toContainEqual(["Checked out URL https://github.com/acme/api-gateway/services/api with public"]);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("a linked repo with no subPath: cwd is the snapshot path itself", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-appdata-"));
		openTestHome(tmp);
		try {
			const repos: RunRepo[] = [
					{ sourceKind: "url" as const, url: "https://github.com/acme/api-gateway", defaultBranch: "main", subPath: null, connectionId: null },
				];
			const ports = fakePorts({
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(ws.cwd).toBe(join(tmp, "worktrees", "pl-inv-1"));
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("a stored subPath that climbs out of the snapshot is skipped instead of widening the cwd (#848)", async () => {
		const repos: RunRepo[] = [
				{ sourceKind: "url" as const, url: "https://github.com/acme/api-gateway", defaultBranch: "main", subPath: "../../outside", connectionId: null },
			];
		const ports = fakePorts({
			snapshotWith: cloneAs(async () => ({
				path: "/app-data/runs/r1/repo",
				head: "abc123def456789",
				branch: "main" as const,
			})),
		});

		const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);
		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toMatch(/no repository could be checked out: .*acme\/api-gateway.* \(.*escapes the snapshot/);
	});

	it("a repo whose subPath is a junction to an outside dir throws escapes the snapshot and is skipped (#848)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-junction-"));
		openTestHome(tmp);
		try {
			const repoDir = join(tmp, "worktrees", "pl-inv-1");
			const outsideDir = join(tmp, "outside");
			mkdirSync(repoDir, { recursive: true });
			mkdirSync(outsideDir, { recursive: true });
			const symlinkType = process.platform === "win32" ? "junction" : "dir";
			symlinkSync(outsideDir, join(repoDir, "linked-sub"), symlinkType);

			const repos: RunRepo[] = [
					{
						sourceKind: "url" as const,
						url: "https://github.com/acme/api-gateway",
						defaultBranch: "main",
						subPath: "linked-sub",
						connectionId: null,
					},
				];
			const ports = fakePorts({
				snapshotWith: cloneAs(async () => ({
					path: repoDir,
					head: "abc123def456789",
					branch: "main" as const,
				})),
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);
			expect(ws.layout).toBe("unmapped");
			expect(ws.note).toMatch(/no repository could be checked out: .*acme\/api-gateway.* \(.*escapes the snapshot: linked-sub/);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("rebuildWorkspace rejects when snapshot restores a link making cwd escape, and leaves missing dir uncreated (OBJ-001)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-rebuild-esc-"));
		const outside = mkdtempSync(join(os.tmpdir(), "pl-outside-esc-"));
		openTestHome(tmp);
		try {
			const runDir = join(tmp, "state", "runs", "inv-1");
			const repoDir = join(runDir, "repo");
			const linked = join(repoDir, "linked");
			const cwd = join(linked, "missing");
			const ws: RunWorkspace = {
				layout: "single",
				cwd,
				repos: [
					{
						name: "repo",
						dir: repoDir,
						head: "abc123def456789",
						sourceKind: "url",
						url: "https://github.com/acme/repo",
						connectionId: null,
						branch: "main",
						subPath: null,
					},
				],
			};
			const ports = fakePorts({
				snapshotWith: vi.fn(async () => {
					mkdirSync(repoDir, { recursive: true });
					symlinkSync(outside, linked, "junction");
					return { snap: {} as never, credential: PUBLIC_CREDENTIAL };
				}),
			});

			await expect(
				rebuildWorkspace(ws, "inv-1", "OpenCode", ports),
			).rejects.toThrow(/is not in the repository/);

			expect(existsSync(join(outside, "missing"))).toBe(false);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("rebuildWorkspace succeeds and cwd exists when linked is a real directory (OBJ-001 control)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-rebuild-ctrl-"));
		openTestHome(tmp);
		try {
			const runDir = join(tmp, "state", "runs", "inv-1");
			const repoDir = join(runDir, "repo");
			const linked = join(repoDir, "linked");
			const cwd = join(linked, "missing");
			const ws: RunWorkspace = {
				layout: "single",
				cwd,
				repos: [
					{
						name: "repo",
						dir: repoDir,
						head: "abc123def456789",
						sourceKind: "url",
						url: "https://github.com/acme/repo",
						connectionId: null,
						branch: "main",
						subPath: null,
					},
				],
			};
			const ports = fakePorts({
				snapshotWith: vi.fn(async () => {
					mkdirSync(cwd, { recursive: true });
					return { snap: {} as never, credential: PUBLIC_CREDENTIAL };
				}),
			});

			const result = await rebuildWorkspace(ws, "inv-1", "OpenCode", ports);
			expect(result.cwd).toBe(cwd);
			expect(existsSync(cwd)).toBe(true);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	describe("rebuildWorkspace creates no folder but the run's own unmapped/ (OBJ-020 #848)", () => {
		function rebuild(cwd: (runDir: string) => string) {
			const tmp = mkdtempSync(join(os.tmpdir(), "pl-rebuild-own-"));
			openTestHome(tmp);
			const runDir = join(tmp, "state", "runs", "inv-1");
			const ws: RunWorkspace = { layout: "unmapped", cwd: cwd(runDir), repos: [] };
			return {
				runDir,
				cwd: ws.cwd,
				run: () => rebuildWorkspace(ws, "inv-1", "OpenCode", fakePorts({})),
				done: () => {
					vi.unstubAllEnvs();
					rmSync(tmp, { recursive: true, force: true });
				},
			};
		}

		it("a recorded cwd that is not there is refused, not created", async () => {
			const t = rebuild((runDir) => join(runDir, "a", "sub", "deep"));
			try {
				await expect(t.run()).rejects.toThrow(/is not in the repository/);
				expect(existsSync(join(t.runDir, "a"))).toBe(false);
			} finally {
				t.done();
			}
		});

		it("an unmapped run's own folder is made again", async () => {
			const t = rebuild((runDir) => join(runDir, "unmapped"));
			try {
				const result = await t.run();
				expect(result.cwd).toBe(t.cwd);
				expect(existsSync(t.cwd)).toBe(true);
			} finally {
				t.done();
			}
		});
	});

	it("a multi-repository follow-up rebuild whose primary repo has a missing subPath rejects even though the recorded cwd exists (OBJ-023 #848)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-rebuild-subpath-"));
		openTestHome(tmp);
		try {
			const runDir = join(tmp, "state", "runs", "inv-1");
			const reposDir = join(runDir, "repos");
			mkdirSync(reposDir, { recursive: true });
			const primaryDir = join(reposDir, "primary");
			const secondaryDir = join(reposDir, "secondary");
			const ws: RunWorkspace = {
				layout: "multi",
				cwd: reposDir,
				repos: [
					{
						name: "primary",
						dir: primaryDir,
						head: "abc123def456789",
						sourceKind: "url",
						url: "https://github.com/acme/primary",
						connectionId: null,
						branch: "main",
						subPath: "svc/api",
					},
					{
						name: "secondary",
						dir: secondaryDir,
						head: "fedcba987654321",
						sourceKind: "url",
						url: "https://github.com/acme/secondary",
						connectionId: null,
						branch: "main",
						subPath: null,
					},
				],
			};
			const ports = fakePorts({
				snapshotWith: vi.fn(async (_target, dest: string) => {
					mkdirSync(dest, { recursive: true });
					return { snap: {} as never, credential: PUBLIC_CREDENTIAL };
				}),
			});

			await expect(
				rebuildWorkspace(ws, "inv-1", "OpenCode", ports),
			).rejects.toThrow(/is not in the repository/);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("a multi-repository follow-up rebuild whose SECONDARY repo has a missing subPath rejects although the primary's is there (OBJ-023 #848)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-rebuild-subpath-2nd-"));
		openTestHome(tmp);
		try {
			const reposDir = join(tmp, "state", "runs", "inv-1", "repos");
			mkdirSync(reposDir, { recursive: true });
			const primaryDir = join(reposDir, "primary");
			const repo = (name: string, dir: string, subPath: string) => ({
				name,
				dir,
				head: "abc123def456789",
				sourceKind: "url" as const,
				url: `https://github.com/acme/${name}`,
				connectionId: null,
				branch: "main",
				subPath,
			});
			const ws: RunWorkspace = {
				layout: "multi",
				cwd: reposDir,
				repos: [
					repo("primary", primaryDir, "svc/api"),
					repo("secondary", join(reposDir, "secondary"), "svc/worker"),
				],
			};
			const ports = fakePorts({
				snapshotWith: vi.fn(async (_target, dest: string) => {
					mkdirSync(dest === primaryDir ? join(dest, "svc", "api") : dest, {
						recursive: true,
					});
					return { snap: {} as never, credential: PUBLIC_CREDENTIAL };
				}),
			});

			await expect(
				rebuildWorkspace(ws, "inv-1", "OpenCode", ports),
			).rejects.toThrow(/svc\/worker is not in the repository/);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("resolveWorkspace with subPath 'linked/missing' over a junction link skips the repo (OBJ-001)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-resolve-junction-"));
		const outside = mkdtempSync(join(os.tmpdir(), "pl-outside-res-"));
		openTestHome(tmp);
		try {
			const repoDir = join(tmp, "worktrees", "pl-inv-1");
			const linked = join(repoDir, "linked");
			const repos: RunRepo[] = [
					{
						sourceKind: "url" as const,
						url: "https://github.com/acme/api",
						defaultBranch: "main",
						subPath: "linked/missing",
						connectionId: null,
					},
				];
			const ports = fakePorts({
				snapshotWith: cloneAs(async () => {
					mkdirSync(repoDir, { recursive: true });
					symlinkSync(outside, linked, "junction");
					return {
						path: repoDir,
						head: "abc123def456789",
						branch: "main" as const,
					};
				}),
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);
			expect(ws.note).toContain("(the sub-path linked/missing is not in the repository)");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("a linked repo with no connectionId: snapshotWith gets a null connectionId", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-appdata-"));
		openTestHome(tmp);
		try {
			const snapshot = cloneAs(async () => ({
				path: "/app-data/repos/github.com/acme/x",
				head: "abc123def456789",
				branch: null,
			}));
			const repos: RunRepo[] = [
					{ sourceKind: "url" as const, url: "https://github.com/acme/x", defaultBranch: null, subPath: null, connectionId: null },
				];
			const ports = fakePorts({
				snapshotWith: snapshot,
			});

			await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(snapshot).toHaveBeenCalledWith(
				{ sourceKind: "url", url: "https://github.com/acme/x", connectionId: null, defaultBranch: null },
				join(tmp, "worktrees", "pl-inv-1"),
				expect.any(AbortSignal),
				undefined,
				"inv-1",
				expect.any(Function),
			);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	describe("every repo the thread opens (#747)", () => {
		let appData = "";
		beforeEach(() => {
			appData = mkdtempSync(join(os.tmpdir(), "pl-ws-"));
		});
		afterEach(() => {
			vi.unstubAllEnvs();
			rmSync(appData, { recursive: true, force: true });
		});
		const wt = (...p: string[]) => join(appData, "worktrees", "pl-inv-1", ...p);
		const at = (dest: string) => ({ path: dest, head: `${dest.endsWith("worker") ? "5d6e7f8" : "1a2b3c4"}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, branch: "main" as const });
		const repo = (url: string, subPath: string | null = null) => ({
			sourceKind: "url" as const,
			url,
			defaultBranch: "main",
			subPath,
			connectionId: null,
		});

		it("two different repos: repos/api and repos/worker, cwd is their parent, the note names both commits", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => {
				if (dest.endsWith("worker")) mkdirSync(join(dest, "svc", "jobs"), { recursive: true });
				return at(dest);
			});
			const repos: RunRepo[] = [
					repo("git@github.com:o/api.git"),
					repo("git@github.com:o/worker.git", "svc/jobs"),
				];
			const ports = fakePorts({
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(snapshot.mock.calls.map((c) => c[1])).toEqual([
				wt("api"),
				wt("worker"),
			]);
			expect(ws.layout).toBe("multi");
			expect(ws.cwd).toBe(wt());
			expect(ws.repos.map((r) => [r.name, r.subPath])).toEqual([
				["api", null],
				["worker", "svc/jobs"],
			]);
			expect(ws.note).toBe(
				"Reading snapshots of 2 repositories: api (URL git@github.com:o/api.git) at main 1a2b3c4, worker (URL git@github.com:o/worker.git/svc/jobs) at main 5d6e7f8. Uncommitted changes are not included.",
			);
		});

		it("a repo that cannot be copied is skipped and named in the note; a primary's failure leads the note (#848)", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => {
				if (dest.endsWith("worker")) throw new Error("repository not found");
				return at(dest);
			});
			const repos: RunRepo[] = [
					repo("git@github.com:o/api.git"),
					repo("git@github.com:o/worker.git"),
				];
			const ports = fakePorts({
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(ws.layout).toBe("single");
			expect(ws.cwd).toBe(wt("api"));
			expect(ws.repos.map((r) => r.name)).toEqual(["api"]);
			expect(ws.note).toContain(
				"Not included, because it could not be copied: URL git@github.com:o/worker.git (repository not found).",
			);

			const swapped: RunRepo[] = [
					repo("git@github.com:o/worker.git"),
					repo("git@github.com:o/api.git"),
				];
			const primaryDown = fakePorts({
				snapshotWith: snapshot,
			});
			const down = await resolveWorkspace(minimalData({ thread: threadWith(swapped) }), primaryDown);
			expect(down.layout).toBe("single");
			expect(down.repos.map((r) => r.name)).toEqual(["api"]);
			expect(down.note.startsWith("Not included, because it could not be copied: URL git@github.com:o/worker.git (repository not found).")).toBe(true);
		});

		it("one repository listed twice is cloned once, keeping the first sub-path", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => at(dest));
			const repos: RunRepo[] = [
					repo("https://github.com/acme/primary"),
					repo("https://github.com/acme/primary", "sub"),
				];
			const ports = fakePorts({
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(snapshot).toHaveBeenCalledTimes(1);
			expect(ws.layout).toBe("single");
			expect(ws.repos[0]).toMatchObject({ name: "repo", subPath: null });
			expect(ws.repos).toHaveLength(1);
		});

		it("two repos with the same folder name: the second gets -2", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => at(dest));
			const repos: RunRepo[] = [
					repo("https://github.com/acme/api"),
					repo("https://github.com/other/api"),
				];
			const ports = fakePorts({
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(ws.repos.map((r) => r.name)).toEqual(["api", "api-2"]);
		});

		it("a repo whose folder name is a hidden agent config directory gets a safe name", async () => {
			openTestHome(appData);
			const repos: RunRepo[] = [
					repo("https://github.com/acme/.gemini"),
					repo("https://github.com/acme/api"),
				];
			const ports = fakePorts({
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => at(dest)),
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(ws.repos.map((r) => r.name)).toEqual(["_gemini", "api"]);
		});

		it("the run records the workspace on the row and hands the prompt every repo", async () => {
			openTestHome(mkdtempSync(join(os.tmpdir(), "pl-appdata-")));
			const updateStatus = vi.fn(async () => true);
			const repos: RunRepo[] = [
					repo("git@github.com:o/api.git"),
					repo("git@github.com:o/worker.git"),
				];
			const ports = fakePorts({
				updateStatus,
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => at(dest)),
			});
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});

			await runThreadJob(
				{ id: "job-1", threadId: "inv-1", attempts: 1 },
				minimalData({ thread: threadWith(repos) }),
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			const [, dto] = updateStatus.mock.calls[0] as unknown as [string, { workspace?: string }];
			const savedWs = JSON.parse(dto.workspace ?? "null");
			expect(savedWs).toMatchObject({ layout: "multi", repos: [{ name: "api" }, { name: "worker" }] });
			// T17: the workspace record carries credential per repo
			for (const r of savedWs.repos) {
				expect(r.credential).toEqual({
					source: "none",
					label: "public",
					via: "none",
				});
			}
			const [opts] = mocks.conductRun.mock.calls[0] as [
				{
					cwd: string;
					roots?: { cwd: string; additional: string[] };
					context: { workspace?: { repos: { path: string }[] } };
				},
			];
			// One parent for an agent without extra directories; the primary repo plus the rest for one with them (#918).
			const parent = join(process.env.PRISMALENS_HOME ?? "", "worktrees", "pl-inv-1");
			expect(opts.cwd).toBe(parent);
			expect(opts.roots).toEqual({ cwd: join(parent, "api"), additional: [join(parent, "worker")] });
			expect(opts.context.workspace?.repos.map((r) => r.path)).toEqual([join(parent, "api"), join(parent, "worker")]);
		});

		it("fills the workspace's snapshot index while the agent starts, before any turn asks for one", async () => {
			openTestHome(mkdtempSync(join(os.tmpdir(), "pl-appdata-")));
			const ports = fakePorts({
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => {
					mkdirSync(dest, { recursive: true });
					const git = (...args: string[]) =>
						execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd: dest, encoding: "utf8" }).trim();
					git("init", "-q", "-b", "main");
					writeFileSync(join(dest, "a.txt"), "one\n");
					git("add", "-A");
					git("commit", "-q", "-m", "init");
					return { ...at(dest), head: git("rev-parse", "HEAD") };
				}),
			});
			const base = join(process.env.PRISMALENS_HOME ?? "", "data", "snapshots", "inv-1", "0.git", "pl-index-base");
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				await vi.waitFor(() => expect(existsSync(base)).toBe(true), { timeout: 6_000 });
				return { runId: "inv-1", error: null, failureKind: "none" };
			});
			await runThreadJob(
				{ id: "job-1", threadId: "inv-1", attempts: 1 },
				minimalData({ thread: threadWith([repo("git@github.com:o/api.git")]) }),
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);
			expect(mocks.conductRun).toHaveBeenCalledTimes(1);
			expect(existsSync(base)).toBe(true);
		});

		it("keeps the harness's last usage_update on the row, and writes nothing for a harness that sends none", async () => {
			openTestHome(mkdtempSync(join(os.tmpdir(), "pl-appdata-")));
			const usage = (used: number) => ({ used, size: 400_000, at: "2026-10-20T09:00:00.000Z" });
			const recordUsage = vi.fn(async () => {});
			const ports = fakePorts({ recordUsage, snapshotWith: cloneAs(async (_src: unknown, dest: string) => at(dest)) });
			const run = () =>
				runThreadJob(
					{ id: "job-1", threadId: "inv-1", attempts: 1 },
					minimalData(),
					{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
					ports,
				);
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (o: { onUsage: (u: unknown) => void }, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				o.onUsage(usage(1_000));
				o.onUsage(usage(182_000));
				return { runId: "inv-1", error: null, failureKind: "none" };
			});
			await run();
			expect(recordUsage).toHaveBeenCalledTimes(2);
			expect(recordUsage).toHaveBeenLastCalledWith("inv-1", usage(182_000));

			recordUsage.mockClear();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});
			await run();
			expect(recordUsage).not.toHaveBeenCalled();
		});

		it("T17b: a follow-up re-records the workspace with the credential the rebuild resolved", async () => {
			const tmp = mkdtempSync(join(os.tmpdir(), "pl-followup-"));
			openTestHome(tmp);
			const runDir = join(tmp, "state", "runs", "inv-followup");
			mkdirSync(runDir, { recursive: true });
			// A follow-up refuses when the harness binary is missing; CI has no opencode.
			const bin = join(tmp, "bin");
			mkdirSync(bin);
			writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
			writeFileSync(join(bin, "opencode.cmd"), "@echo off\n", { mode: 0o755 });
			vi.stubEnv("PATH", bin);
			const resolvedCred = {
				source: "connection" as const,
				label: "token Updated",
				via: "git-host-token",
			};
			const ports = fakePorts({
				findThread: vi.fn(async () => ({
					id: "inv-followup",
					status: "pending",
					harness: "opencode",
					model: "opencode/some-model",
					acpSessionId: "ses_abc",
					workspace: JSON.stringify({
						layout: "single",
						cwd: join(runDir, "repo"),
						repos: [
							{
								name: "repo",
								dir: join(runDir, "repo"),
								sourceKind: "url",
								url: "https://github.com/acme/api",
								subPath: null,
								connectionId: null,
								head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
								branch: "main",
								credential: { source: "none", label: "public", via: "none" },
							},
						],
					}),
				})),
				lastEventSeq: vi.fn(async () => 10),
				snapshotWith: vi.fn(async () => {
					mkdirSync(join(runDir, "repo"));
					return {
						snap: {
							path: join(runDir, "repo"),
							head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
							branch: "main",
						},
						credential: resolvedCred,
					};
				}),
			});

			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(
				async (_o, ioRun: { store: { create(): Promise<void>; append(e: CanonicalEvent): Promise<void> } }) => {
					await ioRun.store.create();
					await ioRun.store.append({ kind: "operator_message", runId: "inv-followup", branchId: "b", path: [], ts: "2026-10-11T00:00:00.000Z", seq: 42, text: "go", mode: "queue", delivered: true });
					return { runId: "inv-followup", error: null, failureKind: "none" };
				},
			);

			await runThreadJob(
				{ id: "job-followup", threadId: "inv-followup", attempts: 1 },
				{
					threadId: "inv-followup",
					resume: {
						text: "how about the rebuilt credential?",
						mode: "queue",
						restore: { status: "completed", completedAt: "2026-09-30T10:00:00.000Z", error: null },
					},
				},
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			// The follow-up rebuilds workspace with snapshotWith and passes updated workspace JSON to store
			expect(ports.snapshotWith).toHaveBeenCalled();
			expect(mocks.conductRun).toHaveBeenCalled();
			const [, dto] = vi.mocked(ports.followUpStatus).mock.calls[1] as [string, { workspace?: string }];
			expect(JSON.parse(dto.workspace ?? "null").repos[0].credential).toEqual(resolvedCred);
			rmSync(tmp, { recursive: true, force: true });
		});
	});

	it("a folder-source repo: snapshot gets kind 'folder' with the folder path as source, and the note says so", async () => {
		const snapshot = cloneAs(async () => ({
			path: "/app-data/runs/inv-1/repo",
			head: "abc123def456789",
			branch: null,
		}));
		const repos: RunRepo[] = [
				{
					sourceKind: "folder" as const,
					url: "/home/dev/checkouts/api-gateway",
					defaultBranch: null,
					subPath: null,
					connectionId: null,
				},
			];
		const ports = fakePorts({
			snapshotWith: snapshot,
		});

		const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

		expect(snapshot).toHaveBeenCalledWith(
			{
				sourceKind: "folder",
				url: "/home/dev/checkouts/api-gateway",
				connectionId: null,
				defaultBranch: null,
			},
			expect.stringMatching(/worktrees[\\/]pl-inv-1$/),
			expect.any(AbortSignal),
			undefined,
			"inv-1",
			expect.any(Function),
		);
		expect(ws.note).toContain("folder");
	});
});

describe("runThreadJob schema validation", () => {
	it("malformed job payload -> throws, not silent degradation", async () => {
		const job = { id: "job-malformed", threadId: "inv-malformed", attempts: 1 };
		const malformedData = {
			// Missing required threadId
			priority: "invalid-priority",
		};

		await expect(
			// biome-ignore lint/suspicious/noExplicitAny: the point is an invalid payload.
			runThreadJob(job, malformedData as any, {
				emit: vi.fn(),
				streamDone: vi.fn(),
				signal: new AbortController().signal,
			}, fakePorts()),
		).rejects.toThrow();
	});

	// Follow-up 4, issue #302 / #537: the schema parse lives INSIDE the
	// failure-persisting try/catch. A payload that carries usable identifiers but fails
	// validation must still leave a terminal "failed" thread row — never a row dangling at "pending" because the parse threw past the handler.
	it("parse failure still persists a failed status from the raw identifiers", async () => {
		const updateStatus = vi.fn(
			async (
				_id: string,
				_dto: {
					status: "running" | "failed" | "completed" | "cancelled";
					error?: string;
					harnessThreadId?: string;
					startedAt?: Date;
				},
			) => true,
		);
		const ports = fakePorts({ updateStatus });

		const job = { id: "job-parse-fail", threadId: "inv-parse-fail", attempts: 1 };
		const malformedDataWithIds = {
			threadId: "inv-parse-fail",
			priority: "invalid-priority",
		};

		await expect(
			runThreadJob(job, malformedDataWithIds as never, {
				emit: vi.fn(),
				streamDone: vi.fn(),
				signal: new AbortController().signal,
			}, ports),
		).rejects.toThrow();

		expect(updateStatus).toHaveBeenCalledWith(
			"inv-parse-fail",
			expect.objectContaining({ status: "failed" }),
		);
		const [, statusDto] = updateStatus.mock.calls[0];
		expect((statusDto as { error?: string }).error).toContain("priority");
	});

	it("an unrunnable harness selection fails the job with the selection's reason", async () => {
		const updateStatus = vi.fn(async () => true);
		const ports = fakePorts({
			updateStatus,
			resolveHarness: vi.fn(async () => ({
				selection: {
					runnable: false as const,
					failure: "no-harness" as const,
					reason: "No coding agent found on PATH.",
				},
			})),
		});

		await expect(
			runThreadJob(
				{ id: "job-1", threadId: "inv-1", attempts: 1 },
				{ threadId: "inv-1"},
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			),
		).rejects.toThrow(/No coding agent found on PATH/);

		expect(updateStatus).toHaveBeenCalledWith(
			"inv-1",
			expect.objectContaining({ status: "failed", error: "No coding agent found on PATH." }),
		);
	});

	it("a chat that fails before it has a workspace keeps the first message, undelivered, with its file but not the file's path", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const ports = fakePorts({
			appendEvents,
			agentRuntime: vi.fn(async () => {
				throw new Error("the agent runtime did not resolve");
			}),
		});
		const file = {
			id: "3f2b8a1c-5d4e-4f6a-9b7c-1a2b3c4d5e6f",
			name: "trace.log",
			mimeType: "text/plain",
			size: 42,
			at: 8,
		};
		const path = "/app-data/attachments/trace.log";
		mocks.conductRun.mockClear();

		await expect(
			runThreadJob(
				{ id: "job-early", threadId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", attempts: 1 },
				{ threadId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", chat: { text: "look at  and say why", attachments: [{ ...file, path }] } },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			),
		).rejects.toThrow("the agent runtime did not resolve");

		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(ports.snapshotWith).not.toHaveBeenCalled();
		const stored = appendEvents.mock.calls.flatMap(([id, events]) => events.map((event) => ({ id, event })));
		const messages = stored.filter(({ event }) => event.kind === "operator_message");
		expect(messages).toEqual([
			{
				id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
				event: expect.objectContaining({
					runId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
					text: "look at  and say why",
					delivered: false,
					attachments: [file],
				}),
			},
		]);
		expect(CanonicalEventSchema.parse(messages[0]?.event)).toMatchObject({ kind: "operator_message", delivered: false });
		expect(JSON.stringify(stored)).not.toContain(path);
	});

	it("a chat that fails before its workspace and cannot save the first message ends failed, asking to send it again and keeping the original error", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {
			throw new Error("database is locked");
		});
		const ports = fakePorts({
			appendEvents,
			agentRuntime: vi.fn(async () => {
				throw new Error("the agent runtime did not resolve");
			}),
		});
		mocks.conductRun.mockClear();

		await expect(
			runThreadJob(
				{ id: "job-unsaved", threadId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", chat: { text: "say why" } },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			),
		).rejects.toThrow("the agent runtime did not resolve");

		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(ports.snapshotWith).not.toHaveBeenCalled();
		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(ports.updateStatus).toHaveBeenLastCalledWith("inv-1", {
			status: "failed",
			error: expect.stringMatching(
				/^The first message could not be saved\. Send it again\.[\s\S]*the agent runtime did not resolve/,
			),
		});
	});

	// #1252: a scheduled run on a sign-in whose terms bar unattended use fails before the agent starts.
	describe("sign-in terms", () => {
		const CLAUDE_REFUSAL =
			'Scheduled runs can\'t use Claude Code on Alibaba Coding Plan key (sk-sp-): its terms say "Using API calls for automated scripts, custom application backends, or any non-interactive batch call scenarios is prohibited." (https://www.alibabacloud.com/help/en/model-studio/coding-plan). Start it yourself, or replace the plan key in ANTHROPIC_API_KEY with a key from outside the plan.';
		const claudePorts = (
			env: Record<string, string>,
			updateStatus = vi.fn(async () => true),
			requestedSecrets?: RunPorts["requestedSecrets"],
		) =>
			fakePorts({
				updateStatus,
				...(requestedSecrets ? { requestedSecrets } : {}),
				agentRuntime: vi.fn(async () => ({ env, note: null })),
				resolveHarness: vi.fn(async () => ({
					selection: { runnable: true as const, harness: "claude-code" as const, auto: false },
				})),
			});
		const run = (ports: RunPorts, data: Partial<ThreadJobData>) =>
			runThreadJob(
				{ id: "job-1", threadId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", ...data },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

		beforeEach(() => {
			vi.stubEnv("ANTHROPIC_API_KEY", "");
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});
		});
		afterEach(() => vi.unstubAllEnvs());

		it("fails a scheduled run on Claude Code's Coding Plan key with the clause, and never starts the agent", async () => {
			const updateStatus = vi.fn(async () => true);
			await expect(run(claudePorts({ ANTHROPIC_API_KEY: "sk-sp-1" }, updateStatus), { startedBy: "schedule" })).rejects.toThrow(CLAUDE_REFUSAL);
			expect(updateStatus).toHaveBeenCalledWith("inv-1", expect.objectContaining({ status: "failed", error: CLAUDE_REFUSAL }));
			expect(mocks.conductRun).not.toHaveBeenCalled();
		});

		it("starts Claude Code on a regular key for a scheduled run and a Coding Plan key for a person", async () => {
			await run(claudePorts({ ANTHROPIC_API_KEY: "sk-live" }), { startedBy: "schedule" });
			await run(claudePorts({ ANTHROPIC_API_KEY: "sk-sp-1" }), {});
			expect(mocks.conductRun.mock.calls.map(([o]) => (o as { harness: string; termsWarning?: string }).harness)).toEqual([
				"claude-code",
				"claude-code",
			]);
		});

		it("judges Claude Code's key from the thread secret ahead of the key in Settings", async () => {
			const refusal = CLAUDE_REFUSAL;
			const updateStatus = vi.fn(async () => true);
			const ports = claudePorts({ ANTHROPIC_API_KEY: "sk-live" }, updateStatus, vi.fn(async () => ({
				deliveries: { ANTHROPIC_API_KEY: "sk-sp-given" },
				redactions: ["sk-sp-given"],
			})));
			await expect(run(ports, { startedBy: "schedule" })).rejects.toThrow(refusal);
			expect(updateStatus).toHaveBeenCalledWith("inv-1", expect.objectContaining({ status: "failed", error: refusal }));
			expect(mocks.conductRun).not.toHaveBeenCalled();
		});
	});
});

describe("the agent's own mode (#673 w21)", () => {
	it("asks for the job's level, else the one the thread holds, else the resolved one, else Ask always, and keeps it on the row", async () => {
		const levelOf = async (job: { accessLevel?: AccessLevel }, resolved?: AccessLevel, held?: AccessLevel | "unread" | "yolo", startedAt: Date | null = null) => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});
			const ports = fakePorts();
			const find = ports.findThread;
			ports.findThread = vi.fn(async (id: string) => {
				if (held === "unread") throw new Error("the record could not be read");
				const thread = await find(id);
				return thread && { ...thread, accessLevel: held ?? null, startedAt };
			});
			const resolve = ports.resolveHarness;
			ports.resolveHarness = vi.fn(async () => ({ ...(await resolve()), ...(resolved ? { accessLevel: resolved } : {}) }));
			await runThreadJob(
				{ id: "job-mode", threadId: "inv-mode", attempts: 1 },
				{ threadId: "inv-mode", ...job },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);
			const [opts] = mocks.conductRun.mock.calls[0] as [{ accessLevel?: AccessLevel }];
			expect(ports.updateStatus).toHaveBeenCalledWith(
				"inv-mode",
				expect.objectContaining({ accessLevel: opts.accessLevel }),
			);
			return opts.accessLevel;
		};
		expect(await levelOf({ accessLevel: "full-access" }, "auto")).toBe("full-access");
		expect(await levelOf({}, "auto")).toBe("auto");
		// A thread that ran once keeps its level when its first turn runs again.
		expect(await levelOf({}, "full-access", "supervised")).toBe("supervised");
		expect(await levelOf({}, "full-access", "unread")).toBe("supervised");
		expect(await levelOf({}, "full-access", "yolo")).toBe("supervised");
		// One that ran before levels were stored asked for everything; one that never ran takes the default.
		expect(await levelOf({}, "full-access", undefined, new Date("2026-01-01"))).toBe("supervised");
		expect(await levelOf({}, "full-access")).toBe("full-access");
		expect(await levelOf({})).toBe("supervised");
	});
});

describe("the run's own agent, model and effort (#673 w52)", () => {
	it("asks the ports for the job's choice and keeps the effort on the row", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
			await io.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		const ports = fakePorts();
		const resolve = ports.resolveHarness;
		ports.resolveHarness = vi.fn(async () => ({ ...(await resolve()), effort: "high" }));
		await runThreadJob(
			{ id: "job-choice", threadId: "inv-choice", attempts: 1 },
			{ threadId: "inv-choice", harness: "opencode", model: null, effort: "high" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);
		expect(ports.resolveHarness).toHaveBeenCalledWith({ harness: "opencode", model: null, effort: "high" });
		const [opts] = mocks.conductRun.mock.calls[0] as [{ effort?: string }];
		expect(opts.effort).toBe("high");
		expect(ports.updateStatus).toHaveBeenCalledWith("inv-choice", expect.objectContaining({ effort: "high" }));
	});
});

describe("one-run consent to a broken agent version is a person's only", () => {
	const start = async (job: Partial<ThreadJobData>) => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
			await io.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		const ports = fakePorts();
		await runThreadJob(
			{ id: "job-consent", threadId: "inv-consent", attempts: 1 },
			{ threadId: "inv-consent", harness: "opencode", ...job },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);
		return {
			choices: vi.mocked(ports.resolveHarness).mock.calls.map(([choice]) => choice),
			runtimes: vi.mocked(ports.agentRuntime).mock.calls.map((call) => {
				const [id, instance, options] = call as unknown[];
				return [id, instance, options];
			}),
		};
	};

	it("hands a person's acceptRating to the harness status", async () => {
		const { choices } = await start({ startedBy: "person", acceptRating: true });
		expect(choices).toEqual([{ harness: "opencode", acceptRating: true }]);
	});

	it("hands a person's acceptRating to the agent runtime", async () => {
		const { runtimes } = await start({ startedBy: "person", acceptRating: true });
		expect(runtimes).toEqual([["opencode", null, { acceptRating: true }]]);
	});

	it("asks neither for consent when the person's run is unflagged", async () => {
		const { choices, runtimes } = await start({ startedBy: "person" });
		expect(choices).toEqual([{ harness: "opencode" }]);
		expect(runtimes).toEqual([["opencode", null, undefined]]);
	});

	it.each<[string, Partial<ThreadJobData>]>([
		["a scheduled run", { startedBy: "schedule" }],
	])("ignores acceptRating in the status and the runtime of %s", async (_name, job) => {
		const { choices, runtimes } = await start({ ...job, acceptRating: true });
		expect(choices.map((c) => [c?.harness, c?.acceptRating])).toEqual([["opencode", undefined]]);
		expect(
			runtimes.map(([id, instance, o]) => [id, instance, (o as { acceptRating?: boolean } | undefined)?.acceptRating]),
		).toEqual([["opencode", null, undefined]]);
	});
});

/**
 * #628: the harness child never gets `process.env` verbatim. The
 * only env `conductRun` receives is the resolved harness's own provider keys,
 * never a `PRISMALENS_*` name — even one sitting right next to a real
 * provider key in the parent process.
 */
describe("harness child env (trust floor, #628)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("hands the run the agent's stored values and its floor; the host env is the engine's to filter (#916)", async () => {
		vi.stubEnv("PRISMALENS_AUTH_SECRET", "leak-me");
		vi.stubEnv("SOME_UNRELATED_HOST_VAR", "noise");
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({
		});
		const policy = prismalensLaunchPolicy({ strict: true });
		const ports = fakePorts({
			agentRuntime: vi.fn(async () => ({ env: { MY_KEY: "v" }, policy, note: null })),
		});

		await runThreadJob(
			{ id: "job-env", threadId: "inv-env", attempts: 1 },
			{ threadId: "inv-env"},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ env: Record<string, string>; policy?: unknown }];
		expect(opts.env).toEqual({ MY_KEY: "v" });
		expect(opts.policy).toEqual(policy);
	});

	it("spawns with the agent's Settings runtime: env, command and arguments (#907)", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ error: null, failureKind: "none" });
		const note = { binaryPath: "/usr/bin/node", configDir: null, envNames: ["MY_KEY"], args: ["agent.mjs"] };
		const ports = fakePorts({
			agentRuntime: vi.fn(async () => ({
				env: { MY_KEY: "v" },
				binaryPath: "/usr/bin/node",
				launchArgs: ["agent.mjs"],
				note,
			})),
		});
		await runThreadJob(
			{ id: "job-rt", threadId: "inv-rt", attempts: 1 },
			{ threadId: "inv-rt"},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ env: Record<string, string>; binaryPath?: string; launchArgs?: string[]; runtimeNote?: unknown },
		];
		expect(opts).toMatchObject({ env: { MY_KEY: "v" }, binaryPath: "/usr/bin/node", launchArgs: ["agent.mjs"], runtimeNote: note });
	});

	it("tells a thread's first run the outside address while outside apps are on, and nothing while off", async () => {
		const optionsOfRun = async () => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockResolvedValue({ report: null });
			await runThreadJob(
				{ id: "job-outside", threadId: "inv-outside", attempts: 1 },
				{ threadId: "inv-outside" },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				fakePorts(),
			);
			return mocks.conductRun.mock.calls[0]?.[0] as { outsideAddresses?: string[] };
		};
		try {
			setOutsidePorts({ local: 41_111, https: 41_112 });
			expect((await optionsOfRun()).outsideAddresses).toEqual(["http://localhost:41111/mcp"]);
		} finally {
			setOutsidePorts(null);
		}
		expect(await optionsOfRun()).not.toHaveProperty("outsideAddresses");
	});
});

describe("run snapshot reaping (#637 N3)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("deletes runs/<id>/repo when the job ends and keeps the transcript", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-reap-"));
		openTestHome(tmp);
		try {
			const runDir = join(tmp, "state", "runs", "inv-reap");
			const origin = join(tmp, "origin");
			mkdirSync(origin);
			writeFileSync(join(origin, "file.txt"), "x");
			const git = (...args: string[]) =>
				execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd: origin });
			git("init", "-q", "-b", "main");
			git("add", "file.txt");
			git("commit", "-q", "-m", "init");
			git("clone", "-q", origin, join(runDir, "repo"));
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async ({ transcriptFile }: { transcriptFile: string }) => {
				mkdirSync(dirname(transcriptFile), { recursive: true });
				writeFileSync(transcriptFile, "known transcript\n");
				return { runId: "inv-1", error: null, failureKind: "none" };
			});

			await runThreadJob(
				{ id: "job-reap", threadId: "inv-reap", attempts: 1 },
				{ threadId: "inv-reap"},
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				fakePorts(),
			);

			expect(existsSync(join(runDir, "repo"))).toBe(false);
			expect(readFileSync(join(tmp, "data", "runs", "inv-reap", "transcript.jsonl"), "utf8")).toBe("known transcript\n");
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("runDirFor (#643 review)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("keeps a run directory directly under runs/ and refuses an id that escapes it", () => {
		const home = process.env.PRISMALENS_HOME as string;
		expect(runDirFor("0b3c2f1e-1111-4222-8333-444455556666")).toBe(
			resolve(home, "state", "runs", "0b3c2f1e-1111-4222-8333-444455556666"),
		);
		for (const bad of ["../../etc", "a/b", "..", "", "staging/../other-id"]) {
			expect(() => runDirFor(bad), bad).toThrow(/Invalid thread id/);
		}
	});
});


/**
 * A message on a finished run continues the same session in the first run's
 * workspace, rebuilt at the same path and commits; it is chat only (#747).
 */
describe("follow-up on a finished run (#747)", () => {
	const HEAD = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
	let tmp: string;
	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-followup-"));
		openTestHome(tmp);
		const bin = join(tmp, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
		writeFileSync(join(bin, "opencode.cmd"), "@echo off\n", { mode: 0o755 });
		vi.stubEnv("PATH", bin);
		mocks.conductRun.mockReset();
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	const restore = { status: "completed" as const, completedAt: "2026-09-30T10:00:00.000Z", error: null };
	const data: ThreadJobData = {
		threadId: "inv-1",
		resume: { text: "why the pool?", mode: "queue", restore },
	};
	function recorded(dir: string) {
		return JSON.stringify({
			layout: "single",
			cwd: dir,
			repos: [
				{ name: "repo", dir, sourceKind: "url", url: "https://github.com/acme/api", subPath: null, connectionId: null, head: HEAD, branch: "main" },
			],
		});
	}
	function followUpPorts(overrides: Partial<RunPorts> = {}) {
		const dir = join(tmp, "worktrees", "pl-inv-1");
		return fakePorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(dir),
			})),
			lastEventSeq: vi.fn(async () => 41),
			snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({ path: dest, head: HEAD, branch: null })),
			...overrides,
		});
	}
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });

	it("keeps the restart workspace, receipt and lease when maintenance refuses the recovered turn before delivery", async () => {
		const releaseLease = vi.fn(async () => {});
		const ports = followUpPorts({ releaseLease });
		const dir = runDirFor(data.threadId);
		mkdirSync(join(dir, "home"), { recursive: true });
		const marker = join(dir, "home", "saved");
		writeFileSync(marker, "interrupted");
		writeReceipt(dir, 12345, 123456);
		const recovery: ThreadJobData = {
			...data,
			resume: {
				text: "PrismaLens restarted.", mode: "queue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};
		await changeAgentProgram("opencode", () => runThreadJob(
			{ id: "job-restart", threadId: "inv-1", attempts: 1 }, recovery, io(), ports,
		));
		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(releaseLease.mock.calls).toEqual([]);
		expect(readFileSync(marker, "utf8")).toBe("interrupted");
		expect(readReceipt(dir)).toMatchObject({ pid: 12345, startedAt: 123456 });
	});

	it("spawns the follow-up with the agent's Settings env and binary path (#907)", async () => {
		const binaryPath = join(tmp, "bin", "opencode");
		const note = { binaryPath, configDir: null, envNames: ["OPENROUTER_API_KEY"], args: [] };
		const ports = followUpPorts({
			agentRuntime: vi.fn(async () => ({ env: { OPENROUTER_API_KEY: "or-1" }, binaryPath, note })),
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		await runThreadJob({ id: "job-rt", threadId: "inv-1", attempts: 1 }, data, io(), ports);
		expect(ports.agentRuntime).toHaveBeenCalledWith("opencode", null);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ env: Record<string, string>; binaryPath?: string; runtimeNote?: unknown }];
		expect(opts.env).toEqual({ OPENROUTER_API_KEY: "or-1" });
		expect(opts.binaryPath).toBe(binaryPath);
		expect(opts.runtimeNote).toEqual(note);
	});

	it("tells a resumed run the outside address while outside apps are on, and nothing while off", async () => {
		const ports = followUpPorts();
		const optionsOfRun = async () => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
				await run.store.create();
				return { runId: "inv-1", report: null, error: null, failureKind: "none" };
			});
			await runThreadJob({ id: "job-outside", threadId: "inv-1", attempts: 1 }, data, io(), ports);
			return mocks.conductRun.mock.calls[0]?.[0] as { sessionCause?: string; outsideAddresses?: string[] };
		};
		try {
			setOutsidePorts({ local: 41_111, https: 41_112 });
			const on = await optionsOfRun();
			expect([on.sessionCause, on.outsideAddresses]).toEqual(["follow_up", ["http://localhost:41111/mcp"]]);
		} finally {
			setOutsidePorts(null);
		}
		const off = await optionsOfRun();
		expect(off.sessionCause).toBe("follow_up");
		expect(off).not.toHaveProperty("outsideAddresses");
	});

	it.each<[string, Partial<ThreadJobData>]>([
		["a person's thread", { startedBy: "person" }],
		["a scheduled run", { startedBy: "schedule" }],
	])("ignores acceptRating in the status and the runtime when a restart recovers %s", async (_name, job) => {
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		const ports = followUpPorts();
		const recovery: ThreadJobData = {
			...data,
			...job,
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				to: { harness: "opencode", acceptRating: true },
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		await runThreadJob({ id: "job-consent-r", threadId: "inv-1", attempts: 1 }, recovery, io(), ports);

		expect(vi.mocked(ports.resolveHarness).mock.calls.filter(([c]) => c?.acceptRating !== undefined)).toEqual([]);
		expect(
			vi.mocked(ports.agentRuntime).mock.calls.map((call) => {
				const [id, instance, options] = call as unknown[];
				return [id, instance, (options as { acceptRating?: boolean } | undefined)?.acceptRating];
			}),
		).toEqual([["opencode", null, undefined]]);
	});

	it("hands a typed reply's resume.to.acceptRating to the agent runtime on a finished schedule thread", async () => {
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		const ports = followUpPorts();
		const reply: ThreadJobData = {
			...data,
			startedBy: "schedule",
			scheduled: {
				scheduleId: "sch-1",
				revision: 1,
				repos: [],
			},
			resume: { ...data.resume!, to: { harness: "opencode", acceptRating: true } },
		};

		await runThreadJob({ id: "job-consent-s", threadId: "inv-1", attempts: 1 }, reply, io(), ports);

		expect(vi.mocked(ports.agentRuntime).mock.calls.map((call) => call.slice(0, 3))).toEqual([
			["opencode", null, { acceptRating: true }],
		]);
	});

	it("a follow-up on a scheduled thread runs (#979)", async () => {
		const check: ThreadJobData = {
			...data,
			chat: { text: "Look at p99." },
			scheduled: {
				scheduleId: "sch-1",
				revision: 1,
				subject: "project",
				repos: [],
			},
		};
		const ports = followUpPorts();
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});

		const result = await runThreadJob({ id: "job-chk", threadId: "inv-1", attempts: 1 }, check, io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: unknown }];
		expect(opts.context).toMatchObject({ thread: { subject: "project" } });
	});


	it("a scheduled run's recovery after a restart keeps its level, and sends PrismaLens's own message about the gap (#981)", async () => {
		const ports = followUpPorts();
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		const recovery: ThreadJobData = {
			...data,
			startedBy: "schedule",
			accessLevel: "auto",
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				afterRestart: true,
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		const resumedAt = new Date("2026-10-28T09:07:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(resumedAt);
			await runThreadJob({ id: "job-r", threadId: "inv-1", attempts: 1 }, recovery, io(), ports);
		} finally {
			vi.useRealTimers();
		}

		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ accessLevel?: string; onSpawn?: unknown; resume: { text: string; afterRestart?: boolean; via: { restart?: { by: string; stoppedAt: string } } } },
		];
		expect(opts.accessLevel).toBe("auto");
		expect(typeof opts.onSpawn).toBe("function");
		expect(opts.resume.text).toMatch(/^PrismaLens stopped at .* and started again at /);
		expect(opts.resume.text).toContain("Continue the thread from your last step.");
		expect(opts.resume.afterRestart).toBeUndefined();
		expect(opts.resume.via.restart).toMatchObject({ by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z" });
	});

	it("a scheduled run recovered after a restart is held to its sign-in's vendor terms (#1252)", async () => {
		const ports = followUpPorts({
			agentRuntime: vi.fn(async () => ({ env: { ANTHROPIC_API_KEY: "sk-sp-1" }, note: null })),
		});
		const recovery: ThreadJobData = {
			...data,
			startedBy: "schedule",
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		await runThreadJob({ id: "job-r3", threadId: "inv-1", attempts: 1 }, recovery, io(), ports);

		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(vi.mocked(ports.settleFollowUp).mock.calls[0]?.[1]).toMatchObject({
			status: "failed",
			error: `Not resumed: Scheduled runs can't use OpenCode on Alibaba Coding Plan key (sk-sp-): its terms say "Using API calls for automated scripts, custom application backends, or any non-interactive batch call scenarios is prohibited." (https://www.alibabacloud.com/help/en/model-studio/coding-plan). Start it yourself, or replace the plan key in ANTHROPIC_API_KEY with a key from outside the plan.`,
		});
	});

	describe("Cursor is interactive-only: a wake is not a person typing", () => {
		const AUP_REFUSAL = /^Scheduled runs can't use Cursor \(legacy\) on .+: its terms say "Accessing the Service through automated or non-human means, whether through a bot, script, or otherwise" \(https:\/\/cursor\.com\/acceptable-use-policy\)\. Start it yourself/;
		const cursorPorts = (env: Record<string, string>) => {
			const dir = join(tmp, "worktrees", "pl-inv-1");
			return followUpPorts({
				findThread: vi.fn(async () => ({
					id: "inv-1",
					status: "pending",
					harness: "cursor",
					model: "cursor/some-model",
					acpSessionId: "ses_abc",
					workspace: recorded(dir),
				})),
				agentRuntime: vi.fn(async () => ({ env, note: null })),
			});
		};
		const typed = (wakeId?: string): ThreadJobData => ({
			...data,
			startedBy: "person",
			resume: { ...data.resume!, ...(wakeId ? { wakeId } : {}) },
		});

		it.each([
			["its login", {}],
			["CURSOR_API_KEY", { CURSOR_API_KEY: "key-1" }],
			["CURSOR_AUTH_TOKEN", { CURSOR_AUTH_TOKEN: "key-1" }],
		])("refuses a wake follow-up on a thread a person started, on %s, before conductRun, though startedBy is person", async (_name, env) => {
			for (const name of ["cursor-agent", "cursor-agent.cmd", "agent", "agent.cmd"]) {
				writeFileSync(join(tmp, "bin", name), "#!/bin/sh\n", { mode: 0o755 });
			}
			const ports = cursorPorts(env);

			const result = await runThreadJob({ id: "job-wake", threadId: "inv-1", attempts: 1 }, typed("11111111-1111-4111-8111-111111111111"), io(), ports);

			expect(mocks.conductRun).not.toHaveBeenCalled();
			expect(result.success).toBe(false);
			expect(result.error).toMatch(AUP_REFUSAL);
			const settled = vi.mocked(ports.settleFollowUp).mock.calls[0]?.[1] as { status: string; lastTurnOutcome: string };
			expect(settled.status).toBe("completed");
			expect(settled.lastTurnOutcome).toBe("error");
		});

		it.each([
			["its login", {}],
			["CURSOR_API_KEY", { CURSOR_API_KEY: "key-1" }],
			["CURSOR_AUTH_TOKEN", { CURSOR_AUTH_TOKEN: "key-1" }],
		])("starts an ordinary typed follow-up on %s", async (_name, env) => {
			for (const name of ["cursor-agent", "cursor-agent.cmd", "agent", "agent.cmd"]) {
				writeFileSync(join(tmp, "bin", name), "#!/bin/sh\n", { mode: 0o755 });
			}
			const ports = cursorPorts(env);
			mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
				await run.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});

			const result = await runThreadJob({ id: "job-typed", threadId: "inv-1", attempts: 1 }, typed(), io(), ports);

			expect(result.success).toBe(true);
			const [opts] = mocks.conductRun.mock.calls[0] as [{ harness: string; resume: { text: string } }];
			expect(opts.harness).toBe("cursor");
			expect(opts.resume.text).toBe("why the pool?");
			expect(vi.mocked(ports.settleFollowUp).mock.calls).toEqual([
				[
					"inv-1",
					{ status: "completed", completedAt: new Date(restore.completedAt), error: null, lastTurnOutcome: "answered" },
					{ stopped: false },
				],
			]);
		});

		const fork: ThreadJobData = {
			threadId: "inv-1",
			startedBy: "person",
			thread: { subject: "none", repositoryId: null, name: null, repos: [], byAgent: true },
			chat: { text: "try it the other way" },
		};
		const forkPorts = () => {
			for (const name of ["cursor-agent", "cursor-agent.cmd", "agent", "agent.cmd"]) {
				writeFileSync(join(tmp, "bin", name), "#!/bin/sh\n", { mode: 0o755 });
			}
			return fakePorts({
				resolveHarness: vi.fn(async () => ({
					selection: { runnable: true as const, harness: "cursor" as const, auto: false },
				})),
				agentRuntime: vi.fn(async () => ({ env: {}, note: null })),
			});
		};

		it("delivers the first message of a fork a person made", async () => {
			mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
				await run.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});

			const result = await runThreadJob({ id: "job-fork", threadId: "inv-1", attempts: 1 }, fork, io(), forkPorts());

			expect(result.success).toBe(true);
			const [opts] = mocks.conductRun.mock.calls[0] as [{ harness: string; context: unknown }];
			expect(opts.harness).toBe("cursor");
			expect(JSON.stringify(opts)).toContain("try it the other way");
		});

		it("refuses the same fork from a schedule, before conductRun", async () => {
			await expect(
				runThreadJob({ id: "job-fork-u", threadId: "inv-1", attempts: 1 }, { ...fork, startedBy: "schedule" }, io(), forkPorts()),
			).rejects.toThrow(AUP_REFUSAL);
			expect(mocks.conductRun).not.toHaveBeenCalled();
		});

		it("refuses a wake on the same fork, before conductRun", async () => {
			forkPorts();
			const ports = cursorPorts({});

			const result = await runThreadJob(
				{ id: "job-fork-w", threadId: "inv-1", attempts: 1 },
				{ ...typed("11111111-1111-4111-8111-111111111111"), thread: fork.thread },
				io(),
				ports,
			);

			expect(mocks.conductRun).not.toHaveBeenCalled();
			expect(result.error).toMatch(AUP_REFUSAL);
		});
	});

	it("a recovery that fails before reaching its agent ends saying why it didn't resume (#981 OBJ-020)", async () => {
		const ports = followUpPorts({
			agentRuntime: vi.fn(async () => {
				throw new Error("the repository could not be cloned");
			}),
		});
		const recovery: ThreadJobData = {
			...data,
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		await runThreadJob({ id: "job-r2", threadId: "inv-1", attempts: 1 }, recovery, io(), ports);

		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(vi.mocked(ports.settleFollowUp).mock.calls[0]?.[1]).toMatchObject({
			status: "failed",
			error: "Not resumed: the repository could not be cloned",
		});
		const said = vi.mocked(ports.appendEvents).mock.calls.flatMap(([, events]) => events as { kind: string }[]);
		expect(said.map((e) => e.kind)).not.toContain("operator_message");
	});

	it("rebuilds at the recorded commit and path, loads the same session after the stored events, and puts the row back untouched", async () => {
		const ports = followUpPorts();
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});

		const result = await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(true);
		expect(ports.snapshotWith).toHaveBeenCalledWith(
			{ sourceKind: "url", url: "https://github.com/acme/api", connectionId: null },
			join(tmp, "worktrees", "pl-inv-1"),
			expect.any(AbortSignal),
			HEAD,
			"inv-1",
		);
		expect(ports.clearEvents).not.toHaveBeenCalled();
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ seqStart: number; model: string; resume: { sessionId: string; text: string; heads: unknown } },
		];
		expect(opts.seqStart).toBe(42);
		expect(opts.model).toBe("opencode/some-model");
		expect(opts.resume).toMatchObject({ sessionId: "ses_abc", text: "why the pool?", heads: [{ name: "repo", head: HEAD }] });
		// An Ask: no status write that delivers; the standing is kept (#673 w59, I1).
		expect(ports.writeResult).not.toHaveBeenCalled();
		expect(ports.updateStatus).not.toHaveBeenCalled();
		expect(vi.mocked(ports.settleFollowUp).mock.calls).toEqual([
			[
				"inv-1",
				{ status: "completed", completedAt: new Date(restore.completedAt), error: null, lastTurnOutcome: "answered" },
				{ stopped: false },
			],
		]);
		expect(existsSync(join(tmp, "worktrees", "pl-inv-1"))).toBe(false);
	});

	it("delayed admission: a follow-up planned as return recomputes route when thread switched back to opencode", async () => {
		const dir = join(tmp, "worktrees", "pl-inv-1");
		const sessions = JSON.stringify({
			opencode: { acpSessionId: "ses_abc", seenSeq: 10, receipts: 1, checkpoint: "chk", model: null, effort: null },
		});
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(dir),
				agentSessions: sessions,
			})),
			events: vi.fn(async () => [
				{
					kind: "operator_message",
					runId: "inv-1",
					branchId: "run",
					path: [],
					seq: 1,
					label: null,
					ts: new Date().toISOString(),
					text: "hello",
					mode: "queue",
					delivered: true,
				} as CanonicalEvent,
			]),
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});

		// Follow-up planned to opencode while thread was on another agent
		const plannedReturnData: ThreadJobData = {
			...data,
			resume: {
				...data.resume!,
				to: { harness: "opencode" },
			},
		};

		const result = await runThreadJob(
			{ id: "job-delayed", threadId: "inv-1", attempts: 1 },
			plannedReturnData,
			io(),
			ports,
		);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{
				harness: string;
				resume: {
					sessionId?: string;
					handoff?: string;
					seed?: unknown;
					back?: { delta?: unknown };
				};
			},
		];
		expect(opts.harness).toBe("opencode");
		expect(opts.resume.sessionId).toBe("ses_abc");
		expect(opts.resume.handoff).toBeUndefined();
		expect(opts.resume.seed).toBeUndefined();
		expect(opts.resume.back).toBeUndefined();
	});

	it("a follow-up in its own session never reads the whole thread, and still knows the calls it made", async () => {
		const at = { runId: "inv-1", branchId: "run", path: [], label: null, ts: new Date().toISOString() };
		const stored = [
			{ ...at, seq: 1, kind: "session_opened", how: "new", harness: "opencode", sharedSet: { revision: "r1", servers: [] } },
			{ ...at, seq: 2, kind: "agent_step", text: "", toolCalls: [{ toolCallId: "call-1", name: "read", args: {} }] },
			{ ...at, seq: 3, kind: "tool_result", result: { toolCallId: "call-2" } },
			{ ...at, seq: 4, kind: "message_received", messageIds: [], sharedRevision: "r2" },
		] as unknown as CanonicalEvent[];
		const asked: (readonly string[] | "everything")[] = [];
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
				agentSessions: JSON.stringify({
					opencode: { acpSessionId: "ses_abc", seenSeq: 4, receipts: 1, checkpoint: "chk", model: null, effort: null },
				}),
			})),
			sharedSet: vi.fn(async () => ({
				servers: [],
				hidden: [],
				revision: "r3",
				instructions: "",
				fingerprint: "fp",
				profile: "own" as const,
			})),
			events: vi.fn(async (_id: string, only?: EventFilter) => {
				asked.push(only?.kinds ?? "everything");
				return stored.filter((e) => !only || only.kinds.includes(e.kind));
			}),
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});

		const result = await runThreadJob({ id: "job-long", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ shared: { held: string }; resume: { sessionId: string; known(): Promise<string[]> } },
		];
		expect(opts.resume.sessionId).toBe("ses_abc");
		expect(opts.shared.held).toBe("r2");
		expect(await opts.resume.known()).toEqual(["call-1", "call-2"]);
		expect(asked).toContainEqual(["session_opened", "message_received", "compaction"]);
		expect(asked).not.toContain("everything");
	});

	it("hands off to a fresh session of another agent, carrying every message, at the run's own level or narrower", async () => {
		for (const bin of ["codex", "codex.cmd"])
			writeFileSync(join(tmp, "bin", bin), "#!/bin/sh\n", { mode: 0o755 });
		const said = (text: string, seq: number): CanonicalEvent => ({
			kind: "operator_message", runId: "inv-1", branchId: "run", path: [], seq, label: null, ts: new Date().toISOString(), text, mode: "queue", delivered: true,
		});
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
			})),
			events: vi.fn(async () => [said("look at checkout", 1), said("not the cache", 2)]),
			resolveHarness: vi.fn(async () => ({ selection: { runnable: true, harness: "codex", auto: false }, model: "gpt-x" })) as never,
			// The clone is untrusted: it commits .prismalens-handoff as a link out of the workspace.
			snapshotWith: cloneAs(async (_src: unknown, dest: string) => {
				mkdirSync(dest, { recursive: true });
				symlinkSync(join(tmp, "outside"), join(dest, ".prismalens-handoff"), "junction");
				return { path: dest, head: HEAD, branch: null };
			}),
		});
		const repo = join(tmp, "worktrees", "pl-inv-1");
		const outside = join(tmp, "outside");
		mkdirSync(outside, { recursive: true });
		let written: { linked: boolean; text: string } | undefined;
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			written = {
				linked: lstatSync(join(repo, ".prismalens-handoff")).isSymbolicLink(),
				text: readFileSync(join(repo, ".prismalens-handoff", "transcript.md"), "utf8"),
			};
			return { runId: "inv-1", error: null, failureKind: "none" };
		});

		await runThreadJob(
			{ id: "job-2", threadId: "inv-1", attempts: 1 },
			{ ...data, resume: { ...data.resume!, to: { harness: "codex" }, handoff: true, afterRestart: true } },
			io(),
			ports,
		);
		expect(written?.linked).toBe(false);
		expect(written?.text).toContain("not the cache");
		expect(existsSync(join(outside, "transcript.md"))).toBe(false);

		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ harness: string; model: string; accessLevel: string; resume: { sessionId?: string; handoff: string; via: { harness: string; handoff: { carried: string } } } },
		];
		expect(opts.harness).toBe("codex");
		expect(opts.model).toBe("gpt-x");
		expect(opts.accessLevel).toBe("supervised");
		expect(opts.resume.sessionId).toBeUndefined();
		expect(opts.resume.handoff).toContain("1. look at checkout\n2. not the cache");
		expect(opts.resume.handoff).toContain("may or may not have completed");
		expect(opts.resume.via).toMatchObject({
			harness: "codex",
			handoff: { from: "opencode", carried: "the conversation and 2 messages" },
		});
	});

	it("a multi-repo handoff puts the transcript where the agent starts, ignored by git, and the worktrees still release (#918)", async () => {
		openTestHome(tmp);
		// This block puts a stub bin dir on PATH; git is the real one.
		vi.stubEnv("PATH", SYSTEM_PATH);
		const src = mkdtempSync(join(os.tmpdir(), "pl-handoff-src-"));
		try {
			const git = (args: string[], cwd = src) => execFileSync("git", args, { cwd }).toString();
			git(["init", "-q", "-b", "main"]);
			writeFileSync(join(src, "a.txt"), "v1");
			git(["add", "a.txt"]);
			git(["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-q", "-m", "init"]);
			const service = new RepoSourceService();
			const root = runWorktreeDir("inv-h");
			const api = await service.snapshot({ kind: "folder", source: src }, join(root, "api"), undefined, undefined, "inv-h");
			const worker = await service.snapshot({ kind: "folder", source: src }, join(root, "worker"), undefined, undefined, "inv-h");
			const repo = (name: string, dir: string, head: string) => ({
				name, dir, sourceKind: "folder" as const, url: src, subPath: null, connectionId: null, head, branch: null,
			});
			const ws: RunWorkspace = {
				layout: "multi",
				cwd: root,
				repos: [repo("api", api.path, api.head), repo("worker", worker.path, worker.head)],
			};

			writeHandoffTranscript(ws, "the transcript");

			// With additionalDirectories the agent starts in the primary repo; without, in the parent.
			for (const cwd of [root, api.path])
				expect(readFileSync(join(cwd, ".prismalens-handoff", "transcript.md"), "utf8")).toBe("the transcript");
			expect(git(["status", "--porcelain", "--ignored=no"], api.path)).toBe("");
			await releaseWorktreesIn(root);
			expect(existsSync(root)).toBe(false);
			expect(git(["worktree", "list", "--porcelain"])).not.toContain("prismalens run inv-h");
		} finally {
			vi.unstubAllEnvs();
			rmSync(src, { recursive: true, force: true });
		}
	});

	it("refuses a recipient that is no longer runnable on handoff (handoff-L7)", async () => {
		for (const bin of ["codex", "codex.cmd"])
			writeFileSync(join(tmp, "bin", bin), "#!/bin/sh\n", { mode: 0o755 });
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
			})),
			events: vi.fn(async () => []),
			resolveHarness: vi.fn(async () => ({
				selection: {
					runnable: false,
					failure: "model-unsupported",
					reason: "Codex refuses gpt-x.",
					harness: "codex",
				},
			})) as unknown as RunPorts["resolveHarness"],
		});

		const result = await runThreadJob(
			{ id: "job-2", threadId: "inv-1", attempts: 1 },
			{ ...data, resume: { ...data.resume!, to: { harness: "codex" }, handoff: true } },
			io(),
			ports,
		);

		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(result.success).toBe(false);
		expect(vi.mocked(ports.settleFollowUp).mock.calls.at(-1)).toEqual([
			"inv-1",
			{
				status: "completed",
				completedAt: new Date(restore.completedAt),
				error: null,
				lastTurnOutcome: "error",
			},
			{ stopped: false },
		]);
		expect(result.error).toContain("Codex refuses gpt-x.");
		expect(ports.appendEvents).toHaveBeenCalledWith(
			"inv-1",
			expect.arrayContaining([
				expect.objectContaining({
					kind: "error",
					message: expect.stringContaining("Codex refuses gpt-x."),
				}),
			]),
		);
	});

	it("puts a continued run back when it fails before the row went live (R4.4)", async () => {
		const ports = followUpPorts();
		mocks.conductRun.mockRejectedValue(new Error("db down"));

		const result = await runThreadJob(
			{ id: "job-2", threadId: "inv-1", attempts: 1 },
			data,
			io(),
			ports,
		);

		expect(result.success).toBe(false);
		expect(vi.mocked(ports.settleFollowUp).mock.calls.at(-1)).toEqual([
			"inv-1",
			{ status: "completed", completedAt: new Date(restore.completedAt), error: null, lastTurnOutcome: "error" },
			{ stopped: false },
		]);
	});

	it("leaves a continued run that went live to own its end state (R4.4)", async () => {
		const ports = followUpPorts();
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", error: "agent died", failureKind: "error" };
		});

		await runThreadJob(
			{ id: "job-2", threadId: "inv-1", attempts: 1 },
			data,
			io(),
			ports,
		);

		expect(vi.mocked(ports.followUpStatus).mock.calls.map(([, dto]) => dto.status)).toEqual(["running"]);
	});

	it("tells the engine the reopened run's model was the operator's, so the agent must take it (R4.2)", async () => {
		const ports = followUpPorts();
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", error: null, failureKind: "none" });

		await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ model: string; modelSource: string }];
		expect(opts).toMatchObject({ model: "opencode/some-model", modelSource: "operator" });
	});

	it("a follow-up asking for the model the environment also names tells the engine it was the operator's, so a reopened session on another takes it", async () => {
		for (const bin of ["claude", "claude.cmd", "claude-agent-acp", "claude-agent-acp.cmd"])
			writeFileSync(join(tmp, "bin", bin), "#!/bin/sh\n", { mode: 0o755 });
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "claude-code",
				model: "claude-opus-5-5",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
			})),
			agentRuntime: vi.fn(async (_id: HarnessId) => ({ env: { ANTHROPIC_MODEL: "claude-sonnet-5-5" }, note: null })),
			resolveHarness: vi.fn(async () => ({ selection: { runnable: true as const, harness: "claude-code" as const, auto: false } })),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", error: null, failureKind: "none" });

		await runThreadJob(
			{ id: "job-2", threadId: "inv-1", attempts: 1 },
			{ ...data, resume: { ...data.resume!, to: { model: "claude-sonnet-5-5" } } },
			io(),
			ports,
		);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ model: string; modelSource: string; resume: { sessionId?: string } }];
		expect({ model: opts.model, modelSource: opts.modelSource, sessionId: opts.resume.sessionId }).toEqual({
			model: "claude-sonnet-5-5",
			modelSource: "operator",
			sessionId: "ses_abc",
		});
	});

	it("passes resume.newer to conductRun when newerRun returns a different head (#673 w27)", async () => {
		const newer = { number: 2, heads: [{ name: "repo", head: "9f8e7d6c5b4a3210" }] };
		const ports = followUpPorts({
			newerRun: vi.fn(async () => newer),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", error: null, failureKind: "none" });

		await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ resume: { newer?: typeof newer } }];
		expect(opts.resume.newer).toEqual(newer);
	});

	it("passes no newer to conductRun when newerRun returns the same head (#673 w27)", async () => {
		const same = { number: 2, heads: [{ name: "repo", head: HEAD }] };
		const ports = followUpPorts({
			newerRun: vi.fn(async () => same),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", error: null, failureKind: "none" });

		await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ resume: { newer?: unknown } }];
		expect(opts.resume.newer).toBeUndefined();
	});

	it("passes no newer and still runs when newerRun rejects (#673 w27)", async () => {
		const ports = followUpPorts({
			newerRun: vi.fn(async () => {
				throw new Error("db failure");
			}),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", error: null, failureKind: "none" });

		const result = await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ resume: { newer?: unknown } }];
		expect(opts.resume.newer).toBeUndefined();
	});

	it("refuses a run whose agent kept no session, says so in the conversation, and puts the row back", async () => {
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: null,
				acpSessionId: null,
				workspace: null,
			})),
		});

		const result = await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(false);
		expect(result.error).toBe("This run cannot be continued: its agent kept no session to reopen.");
		expect(mocks.conductRun).not.toHaveBeenCalled();
		const [, events] = vi.mocked(ports.appendEvents).mock.calls[0] as [string, CanonicalEvent[]];
		expect(events.map((e) => [e.kind, e.seq])).toEqual([
			["operator_message", 42],
			["error", 43],
		]);
		expect(ports.updateStatus).not.toHaveBeenCalled();
		expect(vi.mocked(ports.settleFollowUp).mock.calls.at(-1)?.[1]).toMatchObject({
			status: "completed",
			lastTurnOutcome: "error",
		});
	});

	it("refuses to continue on a harness that can't reopen a session (the local agent), before any clone or conductRun", async () => {
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "local",
				model: "some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
			})),
		});

		const result = await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(false);
		expect(result.error).toBe("Local agent can't reopen a finished session, so a new session starts from the thread's record.");
		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(ports.snapshotWith).not.toHaveBeenCalled();
	});

	it("a commit the source lost fails with git's own text, and no clone is left", async () => {
		const ports = followUpPorts({
			snapshotWith: cloneAs(async (_src: unknown, dest: string) => {
				mkdirSync(dest, { recursive: true });
				throw new Error(`fatal: reference is not a tree: ${HEAD}`);
			}),
		});

		const result = await runThreadJob({ id: "job-2", threadId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.error).toBe(`fatal: reference is not a tree: ${HEAD}`);
		expect(existsSync(join(tmp, "worktrees", "pl-inv-1"))).toBe(false);
	});

	it("the new session's usage is written after the handoff is recorded (handoff-L8)", async () => {
		for (const bin of ["codex", "codex.cmd"])
			writeFileSync(join(tmp, "bin", bin), "#!/bin/sh\n", { mode: 0o755 });
		const said = (text: string, seq: number): CanonicalEvent => ({
			kind: "operator_message", runId: "inv-1", branchId: "run", path: [], seq, label: null, ts: new Date().toISOString(), text, mode: "queue", delivered: true,
		});
		const order: string[] = [];
		let resolveHandoff!: () => void;
		const handoffPromise = new Promise<void>((resolve) => {
			resolveHandoff = resolve;
		});
		const ports = followUpPorts({
			findThread: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
			})),
			events: vi.fn(async () => [said("look at checkout", 1), said("not the cache", 2)]),
			resolveHarness: vi.fn(async () => ({
				selection: { runnable: true as const, harness: "codex" as const, auto: false },
				model: "gpt-x",
			})),
			recordHandoff: vi.fn(async () => {
				await handoffPromise;
				order.push("handoff");
			}),
			recordUsage: vi.fn(async () => {
				order.push("usage");
			}),
		});
		mocks.conductRun.mockImplementation(
			async (
				opts: Parameters<typeof conductRun>[0],
				run: Parameters<typeof conductRun>[1],
			) => {
				await run.store.create();
				if (!opts.onSession || !opts.onUsage) throw new Error("expected onSession and onUsage");
				opts.onSession({ sessionId: "s-new", loadSession: true });
				opts.onUsage({ used: 10, size: 100, at: new Date().toISOString() });
				resolveHandoff();
				return { runId: "inv-1", error: null, failureKind: "none" };
			},
		);

		await runThreadJob(
			{ id: "job-2", threadId: "inv-1", attempts: 1 },
			{ ...data, resume: { ...data.resume!, to: { harness: "codex" }, handoff: true, afterRestart: true } },
			io(),
			ports,
		);

		expect(order).toEqual(["handoff", "usage"]);
		expect(ports.recordHandoff).toHaveBeenCalledWith(
			"inv-1",
			expect.objectContaining({ harness: "codex" }),
		);
		expect(ports.recordUsage).toHaveBeenCalledWith("inv-1", {
			used: 10,
			size: 100,
			at: expect.any(String),
		});
	});

	describe("session_opened: the model a session opened on is recorded (#1166)", () => {
		const sessionOpened = (
			overrides: Partial<Extract<CanonicalEvent, { kind: "session_opened" }>> = {},
		): CanonicalEvent => ({
			kind: "session_opened",
			runId: "inv-1",
			branchId: "run",
			path: [],
			seq: 42,
			label: null,
			ts: "2026-10-11T00:00:00.000Z",
			how: "load",
			cause: "follow_up",
			harness: "opencode",
			model: "m1",
			carrier: "event",
			...overrides,
		});

		function portsWithModel(model: string | null = "m0") {
			const recordModel = vi.fn(async () => {});
			const dir = join(tmp, "worktrees", "pl-inv-1");
			const ports = followUpPorts({
				findThread: vi.fn(async () => ({
					id: "inv-1",
					status: "pending",
					harness: "opencode",
					model,
					acpSessionId: "ses_abc",
					workspace: recorded(dir),
				})),
				recordModel,
			});
			return { ports, recordModel };
		}

		it("stored model 'm0', the engine yields session_opened with how: 'load_broken' and model: 'm1' -> recordModel called once with (id, 'm1')", async () => {
			const { ports, recordModel } = portsWithModel("m0");
			mocks.conductRun.mockImplementation(
				async (
					_opts: Parameters<typeof conductRun>[0],
					run: Parameters<typeof conductRun>[1],
				) => {
					await run.store.create();
					await run.sink(sessionOpened({ how: "load_broken", model: "m1" }));
					return { runId: "inv-1", error: null, failureKind: "none" };
				},
			);

			await runThreadJob(
				{ id: "job-followup", threadId: "inv-1", attempts: 1 },
				data,
				io(),
				ports,
			);

			expect(recordModel).toHaveBeenCalledTimes(1);
			expect(recordModel).toHaveBeenCalledWith("inv-1", "m1");
		});

		it("stored model 'm0', session_opened with how: 'load', model: 'm1' and no modelFrom -> recordModel called with (id, 'm1')", async () => {
			const { ports, recordModel } = portsWithModel("m0");
			mocks.conductRun.mockImplementation(
				async (
					_opts: Parameters<typeof conductRun>[0],
					run: Parameters<typeof conductRun>[1],
				) => {
					await run.store.create();
					await run.sink(sessionOpened({ how: "load", model: "m1" }));
					return { runId: "inv-1", error: null, failureKind: "none" };
				},
			);

			await runThreadJob(
				{ id: "job-followup", threadId: "inv-1", attempts: 1 },
				data,
				io(),
				ports,
			);

			expect(recordModel).toHaveBeenCalledTimes(1);
			expect(recordModel).toHaveBeenCalledWith("inv-1", "m1");
		});

		it("stored model 'm0', session_opened with model: 'm0' -> recordModel not called. And model: null -> not called", async () => {
			const { ports, recordModel } = portsWithModel("m0");
			mocks.conductRun.mockImplementation(
				async (
					_opts: Parameters<typeof conductRun>[0],
					run: Parameters<typeof conductRun>[1],
				) => {
					await run.store.create();
					await run.sink(sessionOpened({ how: "load", model: "m0" }));
					return { runId: "inv-1", error: null, failureKind: "none" };
				},
			);

			await runThreadJob(
				{ id: "job-followup", threadId: "inv-1", attempts: 1 },
				data,
				io(),
				ports,
			);

			expect(recordModel).not.toHaveBeenCalled();

			mocks.conductRun.mockImplementation(
				async (
					_opts: Parameters<typeof conductRun>[0],
					run: Parameters<typeof conductRun>[1],
				) => {
					await run.store.create();
					await run.sink(sessionOpened({ how: "load", model: null }));
					return { runId: "inv-1", error: null, failureKind: "none" };
				},
			);

			await runThreadJob(
				{ id: "job-followup-2", threadId: "inv-1", attempts: 1 },
				data,
				io(),
				ports,
			);

			expect(recordModel).not.toHaveBeenCalled();
		});
	});
});

describe("a chat run (#673)", () => {
	it("hands the engine the message and succeeds, never failing the run", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ runId: "inv-chat", error: null, failureKind: "none" });
		const ports = fakePorts();

		const result = await runThreadJob(
			{ id: "job-chat", threadId: "inv-chat", attempts: 1 },
			{
				threadId: "inv-chat",
				chat: { text: "Is the pool still saturated?" },
			},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ brief?: string }];
		expect(opts).toMatchObject({ brief: "Is the pool still saturated?" });
		expect(result).toMatchObject({ success: true, threadId: "inv-chat" });
		expect(result).not.toHaveProperty("error");
		expect(ports.updateStatus).not.toHaveBeenCalledWith("inv-chat", expect.objectContaining({ status: "failed" }));
	});
});


describe("reads before the run never hold it (#848)", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-prerun-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({
			failureKind: null,
		});
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	const job = (id: string) => [{ id: `job-${id}`, threadId: id, attempts: 1 }, { threadId: id}] as const;

	it("a findThread that never settles does not block the run past ASSEMBLY_MS (#848)", async () => {
		vi.useFakeTimers();
		try {
			let onFindCalled!: () => void;
			const findCalled = new Promise<void>((r) => {
				onFindCalled = r;
			});
			const neverSettlingFind = new Promise<{ status: string }>(() => {});
			const ports = fakePorts({
				findThread: vi.fn(() => {
					onFindCalled();
					return neverSettlingFind as never;
				}),
			});

			const jobPromise = runThreadJob(...job("inv-find-timeout"), io(), ports);
			await findCalled;
			await vi.advanceTimersByTimeAsync(10_100);
			const result = await jobPromise;

			expect(result.success).toBe(true);
			expect(mocks.conductRun).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("toolsServer per run and follow-up (#848)", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-toolsserver-"));
		openTestHome(tmp);
		const bin = join(tmp, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
		writeFileSync(join(bin, "opencode.cmd"), "@echo off\n");
		vi.stubEnv("PATH", bin);
		mocks.conductRun.mockReset();
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	function findWorkspaceCall(mock: { mock: { calls: unknown[] } }): [string, { workspace?: string }] {
		const call = (mock.mock.calls as [string, { workspace?: string }][]).find(
			([, dto]) => dto?.workspace !== undefined,
		);
		expect(call).toBeDefined();
		if (!call) throw new Error("expected call with workspace");
		return call;
	}

	it("toolsServer: the first run persists toolsServer in workspace JSON and leases with it", async () => {
		const lease = vi.fn(async (_id: string, serverName: string) => ({ serverName }) as never);
		const updateStatus = vi.fn(async () => true);
		const ports = fakePorts({
			updateStatus,
			gateway: { lease, revoke: vi.fn() },
		});
		mocks.conductRun.mockImplementation(async (_o, ioRun: { store: { create(): Promise<void> } }) => {
			await ioRun.store.create();
			return { runId: "inv-1", error: null, failureKind: "none" };
		});
		await runThreadJob(
			{ id: "job-ts-1", threadId: "inv-ts-1", attempts: 1 },
			{ threadId: "inv-ts-1"},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);
		expect(lease).toHaveBeenCalledWith("inv-ts-1", "prismalens", expect.any(String), expect.objectContaining({ subject: undefined }), expect.any(Array),expect.any(AbortSignal));
		const leasedName = lease.mock.calls[0]?.[1];
		const updateCall = findWorkspaceCall(updateStatus);
		const parsed = JSON.parse(updateCall[1].workspace ?? "{}");
		expect(parsed.toolsServer).toBe(leasedName);
	});


	it("toolsServer: a follow-up of a run named prismalens-reused1234 serves as prismalens and writes that in its rebuilt workspace (#1101)", async () => {
		const runDir = join(tmp, "state", "runs", "inv-followup");
		mkdirSync(runDir, { recursive: true });
		const lease = vi.fn(async (_id: string, serverName: string) => ({ serverName }) as never);
		const followUpStatus = vi.fn(async () => {});
		const ports = fakePorts({
			gateway: { lease, revoke: vi.fn() },
			followUpStatus,
			findThread: vi.fn(async () => ({
				id: "inv-followup",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: JSON.stringify({
					layout: "single",
					cwd: join(runDir, "repo"),
					toolsServer: "prismalens-reused1234",
					repos: [
						{
							name: "repo",
							dir: join(runDir, "repo"),
							sourceKind: "url",
							url: "https://github.com/acme/api",
							subPath: null,
							connectionId: null,
							head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
							branch: "main",
							credential: { source: "none", label: "public", via: "none" },
						},
					],
				}),
			})),
			lastEventSeq: vi.fn(async () => 10),
			snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({
				path: dest,
				head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
				branch: "main",
			})),
		});

		mocks.conductRun.mockImplementation(
			async (_o, ioRun: { store: { create(): Promise<void>; append(e: CanonicalEvent): Promise<void> } }) => {
				await ioRun.store.create();
				await ioRun.store.append({
					kind: "operator_message",
					runId: "inv-followup",
					branchId: "b",
					path: [],
					ts: "2026-10-11T00:00:00.000Z",
					seq: 42,
					text: "go",
					mode: "queue",
					delivered: true,
				});
				return { runId: "inv-followup", error: null, failureKind: "none" };
			},
		);

		await runThreadJob(
			{ id: "job-followup", threadId: "inv-followup", attempts: 1 },
			{
				threadId: "inv-followup",
				resume: {
					text: "continue",
					mode: "queue",
					restore: { status: "completed", completedAt: "2026-09-30T10:00:00.000Z", error: null },
				},
			},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(lease).toHaveBeenCalledWith("inv-followup", "prismalens", expect.any(String), expect.objectContaining({ subject: undefined }), expect.any(Array),expect.any(AbortSignal));
		const followUpCall = findWorkspaceCall(followUpStatus);
		const parsed = JSON.parse(followUpCall[1].workspace ?? "{}");
		expect(parsed.toolsServer).toBe("prismalens");
	});

	it("toolsServer: a follow-up of a legacy run with no toolsServer leases a fresh name", async () => {
		const runDir = join(tmp, "state", "runs", "inv-legacy");
		mkdirSync(runDir, { recursive: true });
		const lease = vi.fn(async (_id: string, serverName: string) => ({ serverName }) as never);
		const followUpStatus = vi.fn(async () => {});
		const ports = fakePorts({
			gateway: { lease, revoke: vi.fn() },
			followUpStatus,
			findThread: vi.fn(async () => ({
				id: "inv-legacy",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: JSON.stringify({
					layout: "single",
					cwd: join(runDir, "repo"),
					repos: [
						{
							name: "repo",
							dir: join(runDir, "repo"),
							sourceKind: "url",
							url: "https://github.com/acme/api",
							subPath: null,
							connectionId: null,
							head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
							branch: "main",
							credential: { source: "none", label: "public", via: "none" },
						},
					],
				}),
			})),
			lastEventSeq: vi.fn(async () => 10),
			snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({
				path: dest,
				head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
				branch: "main",
			})),
		});

		mocks.conductRun.mockImplementation(
			async (_o, ioRun: { store: { create(): Promise<void>; append(e: CanonicalEvent): Promise<void> } }) => {
				await ioRun.store.create();
				await ioRun.store.append({
					kind: "operator_message",
					runId: "inv-legacy",
					branchId: "b",
					path: [],
					ts: "2026-10-11T00:00:00.000Z",
					seq: 42,
					text: "go",
					mode: "queue",
					delivered: true,
				});
				return { runId: "inv-legacy", error: null, failureKind: "none" };
			},
		);

		await runThreadJob(
			{ id: "job-legacy", threadId: "inv-legacy", attempts: 1 },
			{
				threadId: "inv-legacy",
				resume: {
					text: "continue",
					mode: "queue",
					restore: { status: "completed", completedAt: "2026-09-30T10:00:00.000Z", error: null },
				},
			},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(lease).toHaveBeenCalledWith("inv-legacy", "prismalens", expect.any(String), expect.objectContaining({ subject: undefined }), expect.any(Array),expect.any(AbortSignal));
		const leasedName = lease.mock.calls[0]?.[1];
		const followUpCall = findWorkspaceCall(followUpStatus);
		const parsed = JSON.parse(followUpCall[1].workspace ?? "{}");
		expect(parsed.toolsServer).toBe(leasedName);
	});

	it("persisted and reread harness_tool_call and harness_tools parse with CanonicalEventSchema (#848)", async () => {
		const saved: CanonicalEvent[] = [];
		const ports = fakePorts({
			appendEvents: vi.fn(async (_id: string, events: CanonicalEvent[]) => {
				saved.push(...events);
			}),
		});
		mocks.conductRun.mockReset();
		mocks.conductRun.mockImplementation(
			async (_o, ioRun: { store: { create(): Promise<void>; append(e: CanonicalEvent): Promise<void> } }) => {
				await ioRun.store.create();
				await ioRun.store.append({
					kind: "harness_tool_call",
					runId: "11111111-1111-4111-8111-111111111111",
					branchId: "b",
					path: [],
					ts: "2026-10-24T10:00:00.000Z",
					seq: 1,
					server: "prismalens-abcdefgh23",
					name: "pl_thread_list",
					at: "2026-10-24T10:00:00.000Z",
					turn: "first",
				});
				await ioRun.store.append({
					kind: "harness_tools",
					runId: "11111111-1111-4111-8111-111111111111",
					branchId: "b",
					path: [],
					ts: "2026-10-24T10:00:05.000Z",
					seq: 2,
					server: "prismalens-abcdefgh23",
					turn: "first",
					connected: true,
					calls: [{ name: "pl_thread_list", firstCalledAt: "2026-10-24T10:00:00.000Z", count: 1 }],
				});
				await (ioRun.store as unknown as { finish(r: unknown): Promise<void> }).finish(null);
				return { runId: "inv-1", error: null, failureKind: "none" };
			},
		);
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-events-"));
		openTestHome(tmpDir);
		try {
			await runThreadJob(
				{ id: "job-events", threadId: "inv-1", attempts: 1 },
				{ threadId: "inv-1"},
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);
			expect(saved).toHaveLength(2);
			const reread = JSON.parse(JSON.stringify(saved));
			expect(CanonicalEventSchema.parse(reread[0])).toEqual(saved[0]);
			expect(CanonicalEventSchema.parse(reread[1])).toEqual(saved[1]);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe("pre-run deadline and checkout resilience (C3/C3a, #848)", () => {
	function minimalData(overrides: Partial<ThreadJobData> = {}): ThreadJobData {
		return { threadId: "inv-1", ...overrides };
	}

	const makeRepo = (url: string, subPath: string | null = null): RunRepo => ({
		sourceKind: "url" as const,
		url,
		connectionId: null,
		defaultBranch: "main" as const,
		subPath,
	});

	it("checkout budget: 8 repos, one never finishes -> 7 checked out, 1 skipped as budget with signal aborted", async () => {
		vi.useFakeTimers();
		try {
			const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-budget-"));
			openTestHome(tmpDir);
			const repoUrls = Array.from({ length: 8 }, (_, i) => `https://github.com/acme/repo-${i}`);
			let abortedSignal: AbortSignal | undefined;

			const repos: RunRepo[] = repoUrls.map((u) => makeRepo(u));
			const ports = fakePorts({
				snapshotWith: vi.fn(
					async (
						ref: any,
						dest: string,
						signal?: AbortSignal,
					): Promise<{ snap: Snapshot; credential: typeof PUBLIC_CREDENTIAL }> => {
						const url = typeof ref === "string" ? ref : ref.url;
						if (url.endsWith("repo-7")) {
							abortedSignal = signal;
							return new Promise(() => {});
						}
						mkdirSync(dest, { recursive: true });
						return {
							snap: { path: dest, head: "1a2b3c4d5e6f", branch: "main" },
							credential: PUBLIC_CREDENTIAL,
						};
					},
				),
			});

			const wsPromise = resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);
			await vi.advanceTimersByTimeAsync(600_000);
			const ws = await wsPromise;

			expect(ws.repos).toHaveLength(7);
			expect(ws.note).toContain("Not included, because it could not be copied: URL https://github.com/acme/repo-7 (the time for checkouts ran out).");
			expect(abortedSignal?.aborted).toBe(true);
			rmSync(tmpDir, { recursive: true, force: true });
		} finally {
			vi.useRealTimers();
			vi.unstubAllEnvs();
		}
	});

	it("a setup the checkout budget aborts leaves what it printed in the run log (#925)", async () => {
		vi.useFakeTimers();
		try {
			const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-budget-log-"));
			openTestHome(tmpDir);
			const repos: RunRepo[] = [makeRepo("https://github.com/acme/repo-0")];
			const ports = fakePorts({
				snapshotWith: vi.fn(
					async (
						_ref: any,
						_dest: string,
						_signal?: AbortSignal,
						_at?: string,
						_runId?: string,
						onOutput?: (chunk: string) => void,
					) => {
						onOutput?.("installing deps\n");
						onOutput?.("still installing\n");
						return new Promise<never>(() => {});
					},
				),
			});

			const wsPromise = resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);
			await vi.advanceTimersByTimeAsync(600_000);
			await wsPromise;
			const io = { emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal };
			await logWorkspaceSetup("inv-1", io, ports);

			const [, events] = vi.mocked(ports.appendEvents).mock.calls[0] as [string, CanonicalEvent[]];
			expect(events).toMatchObject([
				{ kind: "script_run", moment: "worktree-made", name: "Setup", status: "aborted", exitCode: null, output: "installing deps\nstill installing" },
			]);
			rmSync(tmpDir, { recursive: true, force: true });
		} finally {
			vi.useRealTimers();
			vi.unstubAllEnvs();
		}
	});

	const ran = (over: object) => ({ status: "ok" as const, exitCode: 0, output: "", ...over });
	/** Ports whose every checkout comes with the same setup run. */
	const portsWhoseSetupRan = (results: ReturnType<typeof ran>[], overrides: Partial<RunPorts> = {}) =>
		fakePorts({
			snapshotWith: vi.fn(async (_ref: RepoRef, dest: string) => {
				mkdirSync(dest, { recursive: true });
				return {
					snap: { path: dest, head: "1a2b3c4d5e6f", branch: "main", setup: { id: `batch-${basename(dest)}`, results } },
					credential: PUBLIC_CREDENTIAL,
				};
			}),
			...overrides,
		});
	const scriptIo = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });

	it.each([
		["a run with a single checkout naming none", ["repo-0"], [undefined]],
		["a run with several repositories naming each", ["api", "web"], ["api", "web"]],
	])("the run log holds one script_run per result and answers the next seq: %s", async (_, repos, where) => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-script-log-"));
		openTestHome(tmpDir);
		const ports = portsWhoseSetupRan(
			[
				ran({ output: "installed\n" }),
				ran({ name: "Build" }),
				ran({ name: "Seed", status: "failed" as const, exitCode: 2, output: "no database\n" }),
			],
			{ lastEventSeq: vi.fn(async () => 10) },
		);
		await resolveWorkspace(
			minimalData({ thread: threadWith(repos.map((r) => makeRepo(`https://github.com/acme/${r}`))) }),
			ports,
		);
		const io = scriptIo();

		const next = await logWorkspaceSetup("inv-1", io, ports);

		const [, events] = vi.mocked(ports.appendEvents).mock.calls[0] as [string, CanonicalEvent[]];
		type ScriptRun = Extract<CanonicalEvent, { kind: "script_run" }>;
		expect(
			(events as ScriptRun[]).map((e) => [e.seq, e.kind, e.moment, e.name, e.where, e.status, e.exitCode, e.output]),
		).toEqual(
			where.flatMap((w, r) =>
				[
					["Setup", "ok", 0, "installed"],
					["Build", "ok", 0, ""],
					["Seed", "failed", 2, "no database"],
				].map(([name, status, exitCode, output], i) => [11 + r * 3 + i, "script_run", "worktree-made", name, w, status, exitCode, output]),
			),
		);
		expect(new Set((events as ScriptRun[]).map((e) => e.batch)).size).toBe(repos.length);
		expect(next).toBe(11 + 3 * repos.length);
		expect(io.emit.mock.calls.map(([e]) => e)).toEqual(events);
		rmSync(tmpDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
	});

	it("a batch already in the log is not written again and answers null", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-script-again-"));
		openTestHome(tmpDir);
		let stored: CanonicalEvent[] = [];
		const ports = portsWhoseSetupRan([ran({ name: "Build" })], {
			events: vi.fn(async () => stored),
			appendEvents: vi.fn(async (_id: string, events: CanonicalEvent[]) => {
				stored = [...stored, ...events];
			}),
		});
		const turn = () =>
			resolveWorkspace(minimalData({ thread: threadWith([makeRepo("https://github.com/acme/api")]) }), ports);
		await turn();
		expect(await logWorkspaceSetup("inv-1", scriptIo(), ports)).toBe(1);
		await turn();
		const io = scriptIo();

		expect(await logWorkspaceSetup("inv-1", io, ports)).toBeNull();

		expect(io.emit).not.toHaveBeenCalled();
		expect(ports.appendEvents).toHaveBeenCalledTimes(1);
		rmSync(tmpDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
	});

	it("a thread working in place in a worktree whose scripts failed gets that worktree's results", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-script-place-"));
		openTestHome(tmpDir);
		const failed = { id: "their-batch", results: [ran({ name: "Seed", status: "failed" as const, exitCode: 2, output: "no database" })] };
		const worked = { id: "other-batch", results: [ran({ name: "Build" })] };
		const borrowed = (dir: string, setup: typeof failed) => {
			mkdirSync(join(tmpDir, dir));
			writeFileSync(join(tmpDir, `${dir}.workspace.json`), JSON.stringify({ id: dir, method: "worktree", createdAt: "2026-01-01T00:00:00.000Z", setup }));
			return join(tmpDir, dir);
		};
		const ports = fakePorts();
		const io = scriptIo();

		await logWorkspaceSetup("inv-1", io, ports, { repos: [], borrowed: { path: borrowed("broken", failed) } } as never);
		const fine = await logWorkspaceSetup("inv-1", io, ports, { repos: [], borrowed: { path: borrowed("fine", worked) } } as never);

		expect(io.emit.mock.calls.map(([e]) => [e.batch, e.name, e.where, e.status, e.exitCode, e.output])).toEqual([
			["their-batch", "Seed", undefined, "failed", 2, "no database"],
		]);
		expect(fine).toBeNull();
		rmSync(tmpDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
	});

	it("keeps no terminal colours in an event, and writes no file for output it holds whole", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-script-tail-"));
		openTestHome(tmpDir);
		const long = "y".repeat(4_500);
		const ports = portsWhoseSetupRan([
			ran({ name: "short", output: "\u001b[32mgreen\u001b[0m\r\ntwo\r\n" }),
			ran({ name: "long", output: long }),
		]);
		await resolveWorkspace(minimalData({ thread: threadWith([makeRepo("https://github.com/acme/api")]) }), ports);

		await logWorkspaceSetup("inv-1", scriptIo(), ports);

		const [, events] = vi.mocked(ports.appendEvents).mock.calls[0] as [string, CanonicalEvent[]];
		const [short, cut] = events as Extract<CanonicalEvent, { kind: "script_run" }>[];
		expect([short?.output, short?.file]).toEqual(["green\ntwo", undefined]);
		expect(cut?.output).toBe("y".repeat(4_000));
		expect(readFileSync(cut?.file as string, "utf8")).toBe(long);
		rmSync(tmpDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
	});

	it("a folder worktree that finishes after the budget is unlocked and removed, not left for the boot sweep (#918)", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-late-"));
		const src = mkdtempSync(join(os.tmpdir(), "pl-late-src-"));
		const git = (args: string[]) => execFileSync("git", args, { cwd: src }).toString();
		git(["init", "-q", "-b", "main"]);
		writeFileSync(join(src, "a.txt"), "v1");
		git(["add", "a.txt"]);
		git(["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-q", "-m", "init"]);
		openTestHome(tmpDir);
		let open = () => {};
		const gate = new Promise<void>((r) => {
			open = r;
		});
		let finished = false;
		vi.useFakeTimers();
		try {
			const repos: RunRepo[] = [{ ...makeRepo(src), sourceKind: "folder" as const }];
			const ports = fakePorts({
				snapshotWith: vi.fn(async (_ref: RepoRef, dest: string, _signal?: AbortSignal, _at?: string, runId?: string) => {
					await gate;
					// Past the budget: the real checkout, deaf to the run's signal, as a git that ignored its kill.
					const snap = await new RepoSourceService().snapshot({ kind: "folder", source: src }, dest, undefined, undefined, runId);
					finished = true;
					return { snap, credential: PUBLIC_CREDENTIAL };
				}),
			});

			const wsPromise = resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);
			await vi.advanceTimersByTimeAsync(600_000);
			const ws = await wsPromise;
			vi.useRealTimers();
			expect(ws.note).toContain("(the time for checkouts ran out)");

			open();
			await vi.waitFor(
				() => {
					expect(finished).toBe(true);
					expect(git(["worktree", "list", "--porcelain"])).not.toContain("prismalens run inv-1");
					expect(existsSync(join(tmpDir, "worktrees", "pl-inv-1"))).toBe(false);
					// The sweep's marker goes last, after the prune that runs in `src`; Windows can't delete a live git's cwd.
					expect(existsSync(join(tmpDir, "worktrees", "pl-inv-1.workspace.json"))).toBe(false);
				},
				{ timeout: 15_000, interval: 50 },
			);
		} finally {
			vi.useRealTimers();
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
			rmSync(src, { recursive: true, force: true });
		}
	});

	it("checkout cancel: a run signal already aborted starts no clone and ends cancelled at once (#848)", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-precancel-"));
		openTestHome(tmpDir);
		try {
			const snapshotWith = vi.fn(async () => new Promise<never>(() => {}));
			const repos: RunRepo[] = [
					makeRepo("https://github.com/acme/repo-a"),
					makeRepo("https://github.com/acme/repo-b"),
				];
			const ports = fakePorts({
				snapshotWith,
			});
			const stop = new AbortController();
			stop.abort(new Error("stopped by the operator"));

			await expect(resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports, stop.signal)).rejects.toThrow("stopped by the operator");
			expect(snapshotWith).not.toHaveBeenCalled();
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
			vi.unstubAllEnvs();
		}
	});

	it("checkout guard: 40 repos -> 32 attempted, 8 skipped as guard", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-guard-"));
		openTestHome(tmpDir);
		try {
			const repoUrls = Array.from({ length: 40 }, (_, i) => `https://github.com/acme/repo-${i}`);
			const snapshotWith = vi.fn(async (_ref: any, dest: string) => {
				mkdirSync(dest, { recursive: true });
				return {
					snap: { path: dest, head: "1a2b3c4d5e6f", branch: "main" },
					credential: PUBLIC_CREDENTIAL,
				};
			});
			const repos: RunRepo[] = repoUrls.map((u) => makeRepo(u));
			const ports = fakePorts({
				snapshotWith,
			});

			const ws = await resolveWorkspace(minimalData({ thread: threadWith(repos) }), ports);

			expect(snapshotWith).toHaveBeenCalledTimes(32);
			expect(ws.repos).toHaveLength(32);
			expect(ws.note.match(/\(over the 32-repository guard\)/g)).toHaveLength(8);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("checkout failure: primary-only failure runs unmapped in a cwd that exists", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-primary-fail-"));
		openTestHome(tmpDir);
		try {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (opts: { cwd: string }) => {
				expect(existsSync(opts.cwd)).toBe(true);
				return {
				};
			});
			const repos: RunRepo[] = [makeRepo("https://github.com/acme/primary")];
			const ports = fakePorts({
				snapshotWith: vi.fn(async () => {
					throw new Error("clone failed");
				}),
			});

			await runThreadJob(
				{ id: "job-1", threadId: "inv-pf", attempts: 1 },
				{ threadId: "inv-pf", thread: threadWith(repos) },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			expect(mocks.conductRun).toHaveBeenCalled();
			const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string }];
			expect(opts.cwd).toContain("unmapped");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("checkout failure: all-checkouts failure runs unmapped in a cwd that exists", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-all-fail-"));
		openTestHome(tmpDir);
		try {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (opts: { cwd: string }) => {
				expect(existsSync(opts.cwd)).toBe(true);
				return {
				};
			});
			const repos: RunRepo[] = [
					makeRepo("https://github.com/acme/repo-a"),
					makeRepo("https://github.com/acme/repo-b"),
				];
			const ports = fakePorts({
				snapshotWith: vi.fn(async () => {
					throw new Error("network down");
				}),
			});

			await runThreadJob(
				{ id: "job-2", threadId: "inv-af", attempts: 1 },
				{ threadId: "inv-af", thread: threadWith(repos) },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			expect(mocks.conductRun).toHaveBeenCalled();
			const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string }];
			expect(opts.cwd).toContain("unmapped");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("checkout failure: primary failure with a working secondary promotes secondary into the run's worktree", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-sec-ok-"));
		openTestHome(tmpDir);
		try {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (opts: { cwd: string }) => {
				expect(existsSync(opts.cwd)).toBe(true);
				return {
				};
			});
			const repos: RunRepo[] = [
					makeRepo("https://github.com/acme/primary"),
					makeRepo("https://github.com/acme/secondary"),
				];
			const ports = fakePorts({
				snapshotWith: vi.fn(async (ref: any, dest: string) => {
					const url = typeof ref === "string" ? ref : ref.url;
					if (url.includes("primary")) throw new Error("primary clone error");
					mkdirSync(dest, { recursive: true });
					return {
						snap: { path: dest, head: "1a2b3c4d5e6f", branch: "main" },
						credential: PUBLIC_CREDENTIAL,
					};
				}),
			});

			await runThreadJob(
				{ id: "job-3", threadId: "inv-sec", attempts: 1 },
				{ threadId: "inv-sec", thread: threadWith(repos) },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			expect(mocks.conductRun).toHaveBeenCalled();
			const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string }];
			expect(opts.cwd).toBe(join(tmpDir, "worktrees", "pl-inv-sec", "secondary"));
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe("a schedule run (#979)", () => {
	let tmp: string;
	const scheduled = {
		scheduleId: "sch-1",
		revision: 3,
		repos: [
			{ sourceKind: "url" as const, url: "https://github.com/acme/frozen", defaultBranch: "main", subPath: null, connectionId: null },
		],
	};
	const data = (over: Partial<ThreadJobData> = {}): ThreadJobData => ({
		threadId: "inv-check",
		scheduled,
		chat: { text: "Look at p99 for the last day." },
		startedBy: "schedule",
		...over,
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });

	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-check-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ failureKind: null });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	it("resolveWorkspace takes the frozen repositories (OBJ-003)", async () => {
		const ports = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const ws = await resolveWorkspace(data(), ports);

		expect(ports.snapshotWith).toHaveBeenCalledTimes(1);
		expect(vi.mocked(ports.snapshotWith).mock.calls[0]?.[0]).toMatchObject({ url: "https://github.com/acme/frozen" });
		expect(ws.layout).toBe("single");
	});

	it("a frozen set with no repository is an unmapped run that names the schedule", async () => {
		const ws = await resolveWorkspace(data({ scheduled: { ...scheduled, repos: [] } }), fakePorts());

		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toBe("Ran without code: this schedule has no repository.");
	});

	it("runs from the schedule: a chat with no subject", async () => {
		const ports = fakePorts();

		const result = await runThreadJob({ id: "job-check", threadId: "inv-check", attempts: 1 }, data(), io(), ports);

		expect(result).toMatchObject({ success: true });
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; brief?: string }];
		expect(opts.context).toMatchObject({
			thread: { subject: "none" },
		});
		expect(opts.context.check).toBeUndefined();
	});

});

describe("a schedule on a project or nothing (#1020)", () => {
	let tmp: string;
	const projectRepo = {
		sourceKind: "url" as const,
		url: "https://github.com/acme/shop",
		defaultBranch: "main",
		subPath: "apps/web",
		connectionId: null,
	};
	const onProject = {
		scheduleId: "sch-p",
		revision: 1,
		subject: "project" as const,
		repositoryId: "repo-1",
		projectName: "shop-monorepo",
		repos: [projectRepo],
	};
	const onNothing = { ...onProject, scheduleId: "sch-n", subject: "none" as const, repositoryId: null, projectName: null, repos: [] };
	const data = (over: Partial<ThreadJobData> = {}): ThreadJobData => ({
		threadId: "inv-sched",
		scheduled: onProject,
		chat: { text: "Run the tests and say what broke." },
		startedBy: "schedule",
		...over,
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	const leased = () => fakePorts({ gateway: { lease: vi.fn(async () => null), revoke: vi.fn() } });

	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-sched-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ failureKind: null });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	it("a project schedule checks out the project it froze and starts in its sub-path", async () => {
		const ports = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => {
				mkdirSync(join(dest, "apps", "web"), { recursive: true });
				return { path: dest, head: "abc123def456789", branch: "main" as const };
			}),
		});
		const ws = await resolveWorkspace(data(), ports);
		expect(vi.mocked(ports.snapshotWith).mock.calls[0]?.[0]).toMatchObject({ url: "https://github.com/acme/shop" });
		expect(ws.cwd.replaceAll("\\", "/")).toMatch(/apps\/web$/);
	});

	it("a schedule with no code runs without code and says the schedule has no project", async () => {
		const ws = await resolveWorkspace(data({ scheduled: onNothing }), fakePorts());
		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toBe("Ran without code: this schedule has no project.");
	});

	it("the saved text opens a chat about the schedule's subject", async () => {
		const ports = leased();
		await runThreadJob(
			{ id: "job-sched", threadId: "inv-sched", attempts: 1 },
			data(),
			io(),
			ports,
		);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; brief?: string }];
		expect(opts.brief).toBe("Run the tests and say what broke.");
		expect(opts.context).toMatchObject({ thread: { subject: "project", name: "shop-monorepo" } });
		expect(vi.mocked(ports.gateway!.lease).mock.calls[0]?.[3]).toMatchObject({ subject: "schedule" });
	});

	it("a no-code schedule's run is offered only the tools a no-subject thread gets", async () => {
		const ports = leased();
		await runThreadJob({ id: "job-sched", threadId: "inv-sched", attempts: 1 }, data({ scheduled: onNothing }), io(), ports);
		expect(vi.mocked(ports.gateway!.lease).mock.calls[0]?.[3]).toMatchObject({ subject: "none" });
	});

	it("hands the schedule's remembered asks to the run, and none when it has none", async () => {
		const remembered = [{ kind: "execute", identity: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }];
		await runThreadJob(
			{ id: "job-sched", threadId: "inv-sched", attempts: 1 },
			data({ scheduled: { ...onProject, alwaysAllow: remembered } }),
			io(),
			fakePorts(),
		);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ alwaysAllow?: unknown }];
		expect(opts.alwaysAllow).toEqual(remembered);
		mocks.conductRun.mockClear();
		await runThreadJob(
			{ id: "job-sched", threadId: "inv-sched", attempts: 1 },
			data(),
			io(),
			fakePorts(),
		);
		const [bare] = mocks.conductRun.mock.calls[0] as [{ alwaysAllow?: unknown }];
		expect(bare.alwaysAllow).toBeUndefined();
	});
});

describe("a project or no-subject thread (#1020)", () => {
	let tmp: string;
	const thread = {
		subject: "project" as const,
		repositoryId: "repo-1",
		name: "shop-monorepo",
		repos: [
			{ sourceKind: "url" as const, url: "https://github.com/acme/shop", defaultBranch: "main", subPath: null, connectionId: null },
		],
	};
	const data = (over: Partial<ThreadJobData> = {}): ThreadJobData => ({
		threadId: "inv-thread",
		thread,
		chat: { text: "Rename the retry helper" },
		...over,
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });

	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-thread-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ failureKind: null, error: null });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	it("checks out the project's own code", async () => {
		const ports = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const ws = await resolveWorkspace(data(), ports);

		expect(vi.mocked(ports.snapshotWith).mock.calls[0]?.[0]).toMatchObject({ url: "https://github.com/acme/shop" });
		expect(ws.layout).toBe("single");
	});

	it("a thread with no project runs without code and says so", async () => {
		const ws = await resolveWorkspace(data({ thread: { ...thread, subject: "none", repositoryId: null, name: null, repos: [] } }), fakePorts());

		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toBe("Ran without code: this thread has no project linked.");
	});

	it("frames a coding chat with the project's name", async () => {
		const ports = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const result = await runThreadJob({ id: "job-thread", threadId: "inv-thread", attempts: 1 }, data(), io(), ports);

		expect(result).toMatchObject({ success: true });
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; brief?: string }];
		expect(opts.context).toMatchObject({ thread: { subject: "project", name: "shop-monorepo" } });
		expect(opts.brief).toBe("Rename the retry helper");
	});

	describe("a plain folder project runs in place (#1020)", () => {
		let folder: string;
		const plainThread = () => ({
			...thread,
			name: "notes",
			repos: [{ sourceKind: "folder" as const, url: folder, defaultBranch: null, subPath: null, connectionId: null, plain: true }],
		});
		beforeEach(() => {
			folder = realpathSync.native(mkdtempSync(join(os.tmpdir(), "pl-plain-")));
		});
		afterEach(() => rmSync(folder, { recursive: true, force: true }));

		it.each(["person", "schedule"] as const)("a %s's thread works in the folder itself: no snapshot, no branch, nothing to diff", async (startedBy) => {
			const ports = fakePorts();
			const ws = await resolveWorkspace(data({ thread: plainThread(), startedBy }), ports);
			expect(ws).toMatchObject({ layout: "folder", cwd: folder, repos: [] });
			expect(ports.snapshotWith).not.toHaveBeenCalled();
			expect(ws.note).toContain("not undone");
		});

		it("a run with no thread never touches a plain folder", async () => {
			const ports = fakePorts();
			const bare = await resolveWorkspace(data({ thread: undefined }), ports);
			expect(bare.layout).toBe("unmapped");
			expect(bare.note).toBe("Ran without code: this run has no repository.");
			expect(ports.snapshotWith).not.toHaveBeenCalled();
		});

		it("a folder swapped for a link is not run in", async () => {
			const target = mkdtempSync(join(os.tmpdir(), "pl-plain-target-"));
			const link = join(folder, "door");
			symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
			const t = plainThread();
			const ws = await resolveWorkspace(data({ thread: { ...t, repos: [{ ...t.repos[0], url: link }] } as never }), fakePorts());
			expect(ws.layout).toBe("unmapped");
			rmSync(target, { recursive: true, force: true });
		});

		it("a folder reached through a linked parent is not run in (#1020)", async () => {
			mkdirSync(join(folder, "real", "notes"), { recursive: true });
			symlinkSync(join(folder, "real"), join(folder, "alias"), process.platform === "win32" ? "junction" : "dir");
			const t = plainThread();
			const ws = await resolveWorkspace(data({ thread: { ...t, repos: [{ ...t.repos[0], url: join(folder, "alias", "notes") }] } as never }), fakePorts());
			expect(ws.layout).toBe("unmapped");
		});

		it("a follow-up keeps the folder only while the project still names it as a plain folder", async () => {
			const ws: RunWorkspace = { layout: "folder", cwd: folder, repos: [] };
			const again = await rebuildWorkspace(ws, "inv-thread", "OpenCode", fakePorts(), undefined, false, folder);
			expect(again).toMatchObject({ layout: "folder", cwd: folder });
			await expect(rebuildWorkspace(ws, "inv-thread", "OpenCode", fakePorts(), undefined, false, null)).rejects.toThrow(/changed/);
		});

		it("a handoff never deletes a folder of the user's that holds the transcript's name", () => {
			const mine = join(folder, ".prismalens-handoff");
			mkdirSync(mine);
			writeFileSync(join(mine, "keep.txt"), "mine");
			writeHandoffTranscript({ layout: "folder", cwd: folder, repos: [] }, "t");
			expect(readFileSync(join(mine, "keep.txt"), "utf8")).toBe("mine");
			expect(existsSync(join(mine, "transcript.md"))).toBe(false);
		});
	});

	it("a subfolder project starts the agent in its sub-path, and a link on the way is refused", async () => {
		const sub = { ...thread, repos: [{ ...thread.repos[0], subPath: "packages/api" }] };
		const ports = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => {
				mkdirSync(join(dest, "packages", "api"), { recursive: true });
				return { path: dest, head: "abc123def456789", branch: "main" as const };
			}),
		});
		const ws = await resolveWorkspace(data({ thread: sub as never }), ports);
		expect(ws.cwd).toBe(join(runWorktreeDir("inv-thread"), "packages", "api"));

		const outside = mkdtempSync(join(os.tmpdir(), "pl-sub-out-"));
		const linked = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => {
				mkdirSync(join(dest, "packages"), { recursive: true });
				mkdirSync(join(dest, "real"), { recursive: true });
				symlinkSync(join(dest, "real"), join(dest, "packages", "api"), process.platform === "win32" ? "junction" : "dir");
				return { path: dest, head: "abc123def456789", branch: "main" as const };
			}),
		});
		const refused = await resolveWorkspace(data({ thread: sub as never, threadId: "inv-thread2" }), linked);
		expect(refused.layout).toBe("unmapped");
		expect(refused.note).toContain("goes through a link");
		rmSync(outside, { recursive: true, force: true });
	});
});

describe("a thread runs the same whoever started it", () => {
	const ended = { error: null, failureKind: "none" };
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	// The last one is a job an older version stored: its flags must still parse, and change nothing.
	const starters: [string, Partial<ThreadJobData>][] = [
		["a schedule's thread", { startedBy: "schedule" }],
		["a job stored as unattended", { startedBy: "schedule", unattended: true } as Partial<ThreadJobData>],
		["a job stored as waiting for asks", { startedBy: "schedule", unattended: false, waitForAsks: true } as Partial<ThreadJobData>],
	];
	const treatment = (opts: Record<string, unknown>) => ({
		policy: opts.policy,
		accessLevel: opts.accessLevel,
		limits: opts.limits,
		promptTimeoutMs: opts.promptTimeoutMs,
		askTimeoutMs: opts.askTimeoutMs,
		questionTimeoutMs: opts.questionTimeoutMs,
		unattended: opts.unattended,
		waitForAsks: opts.waitForAsks,
	});
	const noClock = {
		accessLevel: undefined,
		limits: undefined,
		promptTimeoutMs: undefined,
		askTimeoutMs: null,
		questionTimeoutMs: null,
		unattended: undefined,
		waitForAsks: undefined,
	};

	describe("the first run", () => {
		beforeEach(() => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockResolvedValue(ended);
		});
		const start = async (job: Partial<ThreadJobData>, strict: boolean) => {
			const lease = vi.fn(async (..._args: unknown[]) => null);
			const ports = fakePorts({
				agentRuntime: vi.fn(async () => ({ env: { GITLAB_TOKEN: "stored" }, policy: prismalensLaunchPolicy({ strict }), note: null })),
				gateway: { lease, revoke: vi.fn() },
			});
			mocks.conductRun.mockClear();
			await runThreadJob(
				{ id: "job-same", threadId: "inv-same", attempts: 1 },
				{ threadId: "inv-same", accessLevel: "full-access", ...job },
				io(),
				ports,
			);
			const [opts] = mocks.conductRun.mock.calls[0] as [Record<string, unknown>];
			return { opts: { ...treatment(opts), env: opts.env }, scope: lease.mock.calls[0]?.[3] };
		};

		it.each(starters.flatMap(([name, job]) => [false, true].map((strict) => ({ name, job, strict }))))(
			"$name keeps the environment, tokens, level, tools and open-ended turn a person's has (strict environment: $strict)",
			async ({ job, strict }) => {
				const person = await start({ startedBy: "person" }, strict);
				expect(person.opts).toEqual({
					...noClock,
					accessLevel: "full-access",
					policy: prismalensLaunchPolicy({ strict }),
					env: { GITLAB_TOKEN: "stored" },
				});
				expect(await start(job, strict)).toEqual(person);
			},
		);
	});

	describe("a follow-up", () => {
		const HEAD = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
		let tmp: string;
		beforeEach(() => {
			tmp = mkdtempSync(join(os.tmpdir(), "pl-clock-"));
			openTestHome(tmp);
			const bin = join(tmp, "bin");
			mkdirSync(bin);
			writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
			writeFileSync(join(bin, "opencode.cmd"), "@echo off\n", { mode: 0o755 });
			vi.stubEnv("PATH", bin);
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
				await run.store.create();
				return { runId: "inv-1", error: null, failureKind: "none" };
			});
		});
		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		});
		const resume = { text: "why the pool?", mode: "queue" as const, restore: { status: "completed" as const, completedAt: "2026-09-30T10:00:00.000Z", error: null } };
		const follow = async (job: Partial<ThreadJobData>) => {
			const dir = join(tmp, "worktrees", "pl-inv-1");
			const lease = vi.fn(async (..._args: unknown[]) => null);
			const ports = fakePorts({
				findThread: vi.fn(async () => ({
					id: "inv-1",
					status: "pending",
					harness: "opencode",
					model: "opencode/some-model",
					acpSessionId: "ses_abc",
					workspace: JSON.stringify({
						layout: "single",
						cwd: dir,
						repos: [{ name: "repo", dir, sourceKind: "url", url: "https://github.com/acme/api", subPath: null, connectionId: null, head: HEAD, branch: "main" }],
					}),
				})),
				lastEventSeq: vi.fn(async () => 41),
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({ path: dest, head: HEAD, branch: null })),
				gateway: { lease, revoke: vi.fn() },
			});
			await runThreadJob(
				{ id: "job-clock-f", threadId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", resume, ...job },
				io(),
				ports,
			);
			const [opts] = mocks.conductRun.mock.calls[0] as [Record<string, unknown>];
			return { opts, scope: lease.mock.calls[0]?.[3] };
		};

		it.each(starters)("on %s arms no clock, its asks wait for an answer, and it launches as a person's does", async (_name, job) => {
			const person = await follow({ startedBy: "person" });
			mocks.conductRun.mockClear();
			const { opts, scope } = await follow(job);
			expect({ opts: treatment(opts), scope }).toEqual({ opts: treatment(person.opts), scope: person.scope });
			expect(treatment(opts)).toEqual({ policy: prismalensLaunchPolicy(), ...noClock });
		});
	});
});
