// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AccessLevel, HarnessId } from "@prismalens/config/harness";
import { type CanonicalEvent, CanonicalEventSchema, type InvestigationJobData, type RunWorkspace } from "@prismalens/contracts";
import { type conductRun, prismalensLaunchPolicy, withPreRunCoverage } from "@prismalens/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateTimelineEntryDto } from "../../modules/timeline/dto/index.js";
import { readReceipt, writeReceipt } from "./harness-receipt.js";
import { changeAgentProgram } from "../../core/harness/agent-use.js";
import { RepoSourceService, type Snapshot } from "../../core/harness/repo-source.service.js";
import type { IncidentRepo, RepoRef, RunPorts } from "./run-ports.js";

vi.setConfig({ testTimeout: 9_000 }); // slowest test 2859 ms; 3x, rounded up to the second, at least 5 s (#1154)

const mocks = vi.hoisted(() => ({ conductRun: vi.fn(), logged: [] as unknown[][] }));
const SYSTEM_PATH = process.env.PATH ?? "";

vi.mock("@prismalens/engine", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@prismalens/engine")>();
	return {
		...actual,
		conductRun: mocks.conductRun,
	};
});

vi.mock("@prismalens/logger", () => ({
	Logger: vi.fn(function MockLogger() {
		const record = (...args: unknown[]) => void mocks.logged.push(args);
		return { info: vi.fn(record), error: vi.fn(record), warn: vi.fn(record), debug: vi.fn(record) };
	}),
	enrichContext: vi.fn(),
}));

vi.mock("@prismalens/logger/standalone", () => ({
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
	turnLimitMsOf,
	writeHandoffTranscript,
	default: runInvestigationJob,
} = await import("./investigation-run.js");
const { releaseWorktreesIn, runWorktreeDir, setRunWorkspaceSource } = await import("../../core/harness/run-worktree.js");
const { DEFAULT_RUN_WORKSPACE_SETTINGS } = await import("@prismalens/contracts");

// These cases read Remove unless changed, the default before #925's ruling made it keep-until-resolved.
beforeEach(() =>
	setRunWorkspaceSource({
		global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } }),
		override: () => undefined,
		locations: () => [],
		serviceIdOf: async () => null,
		record: () => {},
	}),
);
afterEach(() => setRunWorkspaceSource(null));

/** A `RunPorts` double covering exactly what the job makes. */
function fakePorts(overrides: Partial<RunPorts> = {}): RunPorts {
	return {
		findInvestigation: vi.fn(async () => ({ id: "inv-1", status: "running", harness: null, model: null, acpSessionId: null, workspace: null })),
		updateStatus: vi.fn(async () => true),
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
		createTimelineEntry: vi.fn(async (_dto: CreateTimelineEntryDto) => {}),
		agentRuntime: vi.fn(async (_id: HarnessId) => ({ env: {}, note: null })),
		resolveHarness: vi.fn(async () => ({
			selection: { runnable: true as const, harness: "opencode" as const, auto: true },
		})),
		getIncident: vi.fn(async () => ({ title: "Checkout 5xx" })),
		incidentRepos: vi.fn(async () => []),
		snapshotWith: cloneAs(async () => ({ path: "/app-data/repos/clone", head: "abc123def456", branch: "main" as const })),
		resolveConnectors: vi.fn(async () => []),
		contextPack: vi.fn(async () => null),
		...overrides,
	};
}

describe("resolveWorkspace (per-investigation harness cwd)", () => {
	function minimalData(overrides: Partial<InvestigationJobData> = {}): InvestigationJobData {
		return { threadId: "inv-1", incidentId: "inc-1", ...overrides };
	}

	it("no linked repo: an UNMAPPED scratch dir under the app-data dir, and it exists on disk", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-appdata-"));
		openTestHome(tmp);
		try {
			const ports = fakePorts({ incidentRepos: vi.fn(async () => []) });
			const ws = await resolveWorkspace(minimalData(), ports);

			expect(ws.layout).toBe("unmapped");
			expect(ws.cwd).toBe(join(tmp, "state", "runs", "inv-1", "unmapped"));
			expect(existsSync(ws.cwd)).toBe(true);
			expect(ws.note).toContain("no repository linked");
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
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					{
						sourceKind: "url" as const,
						url: "https://github.com/acme/api-gateway",
						defaultBranch: "main",
						subPath: "services/api",
						connectionId: "conn-1",
						serviceName: "checkout",
					},
				]),
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData(), ports);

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
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					{ sourceKind: "url" as const, url: "https://github.com/acme/api-gateway", defaultBranch: "main", subPath: null, connectionId: null, serviceName: "checkout" },
				]),
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(ws.cwd).toBe(join(tmp, "worktrees", "pl-inv-1"));
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("a stored subPath that climbs out of the snapshot is skipped instead of widening the cwd (#848)", async () => {
		const ports = fakePorts({
			incidentRepos: vi.fn(async () => [
				{ sourceKind: "url" as const, url: "https://github.com/acme/api-gateway", defaultBranch: "main", subPath: "../../outside", connectionId: null, serviceName: "checkout" },
			]),
			snapshotWith: cloneAs(async () => ({
				path: "/app-data/runs/r1/repo",
				head: "abc123def456789",
				branch: "main" as const,
			})),
		});

		const ws = await resolveWorkspace(minimalData(), ports);
		expect(ws.layout).toBe("unmapped");
		expect(ws.checkoutsSkipped).toEqual([
			{ repo: "https://github.com/acme/api-gateway", code: "failed", reason: expect.stringMatching(/escapes the snapshot/) },
		]);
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

			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					{
						sourceKind: "url" as const,
						url: "https://github.com/acme/api-gateway",
						defaultBranch: "main",
						subPath: "linked-sub",
						connectionId: null,
						serviceName: "checkout",
					},
				]),
				snapshotWith: cloneAs(async () => ({
					path: repoDir,
					head: "abc123def456789",
					branch: "main" as const,
				})),
			});

			const ws = await resolveWorkspace(minimalData(), ports);
			expect(ws.layout).toBe("unmapped");
			expect(ws.checkoutsSkipped).toEqual([
				{
					repo: "https://github.com/acme/api-gateway",
					code: "failed",
					reason: expect.stringMatching(/escapes the snapshot: linked-sub/),
				},
			]);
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
						services: ["api"],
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
						services: ["api"],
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
						services: ["api"],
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
						services: ["worker"],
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
				services: [name],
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

	it("resolveWorkspace with subPath 'linked/missing' over a junction link skips the repo with code failed (OBJ-001)", async () => {
		const tmp = mkdtempSync(join(os.tmpdir(), "pl-resolve-junction-"));
		const outside = mkdtempSync(join(os.tmpdir(), "pl-outside-res-"));
		openTestHome(tmp);
		try {
			const repoDir = join(tmp, "worktrees", "pl-inv-1");
			const linked = join(repoDir, "linked");
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					{
						sourceKind: "url" as const,
						url: "https://github.com/acme/api",
						defaultBranch: "main",
						subPath: "linked/missing",
						connectionId: null,
						serviceName: "checkout",
					},
				]),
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

			const ws = await resolveWorkspace(minimalData(), ports);
			expect(ws.checkoutsSkipped).toEqual([
				{
					repo: "https://github.com/acme/api",
					code: "failed",
					reason: "the sub-path linked/missing is not in the repository",
				},
			]);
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
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					{ sourceKind: "url" as const, url: "https://github.com/acme/x", defaultBranch: null, subPath: null, connectionId: null, serviceName: "checkout" },
				]),
				snapshotWith: snapshot,
			});

			await resolveWorkspace(minimalData(), ports);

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

	describe("every repo the incident touches (#747)", () => {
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
		const repo = (url: string, serviceName: string, subPath: string | null = null) => ({
			sourceKind: "url" as const,
			url,
			defaultBranch: "main",
			subPath,
			connectionId: null,
			serviceName,
		});

		it("two services with different repos: repos/api and repos/worker, cwd is their parent, the note names both commits", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => {
				if (dest.endsWith("worker")) mkdirSync(join(dest, "svc", "jobs"), { recursive: true });
				return at(dest);
			});
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					repo("git@github.com:o/api.git", "checkout"),
					repo("git@github.com:o/worker.git", "jobs", "svc/jobs"),
				]),
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(snapshot.mock.calls.map((c) => c[1])).toEqual([
				wt("api"),
				wt("worker"),
			]);
			expect(ws.layout).toBe("multi");
			expect(ws.cwd).toBe(wt());
			expect(ws.repos.map((r) => [r.name, r.services, r.subPath])).toEqual([
				["api", ["checkout"], null],
				["worker", ["jobs"], "svc/jobs"],
			]);
			expect(ws.note).toBe(
				"Investigating snapshots of 2 repositories: api (URL git@github.com:o/api.git) at main 1a2b3c4, worker (URL git@github.com:o/worker.git/svc/jobs) at main 5d6e7f8. Uncommitted changes are not included.",
			);
		});

		it("a repo that cannot be copied is skipped and named in the note; a primary's failure leads the note (#848)", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => {
				if (dest.endsWith("worker")) throw new Error("repository not found");
				return at(dest);
			});
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					repo("git@github.com:o/api.git", "checkout"),
					repo("git@github.com:o/worker.git", "jobs"),
				]),
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(ws.layout).toBe("single");
			expect(ws.cwd).toBe(wt("api"));
			expect(ws.repos.map((r) => r.name)).toEqual(["api"]);
			expect(ws.note).toContain(
				"Not included, because it could not be copied: URL git@github.com:o/worker.git (repository not found).",
			);

			const primaryDown = fakePorts({
				incidentRepos: vi.fn(async () => [
					repo("git@github.com:o/worker.git", "checkout"),
					repo("git@github.com:o/api.git", "jobs"),
				]),
				snapshotWith: snapshot,
			});
			const down = await resolveWorkspace(minimalData(), primaryDown);
			expect(down.layout).toBe("single");
			expect(down.repos.map((r) => r.name)).toEqual(["api"]);
			expect(down.note.startsWith("Not included, because it could not be copied: URL git@github.com:o/worker.git (repository not found).")).toBe(true);
		});

		it("one repository linked by two services is cloned once with both service names", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => at(dest));
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					repo("https://github.com/acme/primary", "checkout"),
					repo("https://github.com/acme/primary", "cart", "sub"),
				]),
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(snapshot).toHaveBeenCalledTimes(1);
			expect(ws.layout).toBe("single");
			expect(ws.repos[0]).toMatchObject({ name: "repo", services: ["checkout", "cart"], subPath: null });
		});

		it("two repos with the same folder name: the second gets -2", async () => {
			openTestHome(appData);
			const snapshot = cloneAs(async (_src: unknown, dest: string) => at(dest));
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					repo("https://github.com/acme/api", "checkout"),
					repo("https://github.com/other/api", "billing"),
				]),
				snapshotWith: snapshot,
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(ws.repos.map((r) => r.name)).toEqual(["api", "api-2"]);
		});

		it("a repo whose folder name is a hidden agent config directory gets a safe name", async () => {
			openTestHome(appData);
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					repo("https://github.com/acme/.gemini", "checkout"),
					repo("https://github.com/acme/api", "billing"),
				]),
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => at(dest)),
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(ws.repos.map((r) => r.name)).toEqual(["_gemini", "api"]);
		});

		it("the run records the workspace on the row and hands the prompt every repo", async () => {
			openTestHome(mkdtempSync(join(os.tmpdir(), "pl-appdata-")));
			const updateStatus = vi.fn(async () => true);
			const ports = fakePorts({
				updateStatus,
				incidentRepos: vi.fn(async () => [
					repo("git@github.com:o/api.git", "checkout"),
					repo("git@github.com:o/worker.git", "jobs"),
				]),
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => at(dest)),
			});
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
			});

			await runInvestigationJob(
				{ id: "job-1", investigationId: "inv-1", attempts: 1 },
				minimalData(),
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

		it("keeps the harness's last usage_update on the row, and writes nothing for a harness that sends none", async () => {
			openTestHome(mkdtempSync(join(os.tmpdir(), "pl-appdata-")));
			const usage = (used: number) => ({ used, size: 400_000, at: "2026-10-20T09:00:00.000Z" });
			const recordUsage = vi.fn(async () => {});
			const ports = fakePorts({ recordUsage, snapshotWith: cloneAs(async (_src: unknown, dest: string) => at(dest)) });
			const run = () =>
				runInvestigationJob(
					{ id: "job-1", investigationId: "inv-1", attempts: 1 },
					minimalData(),
					{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
					ports,
				);
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (o: { onUsage: (u: unknown) => void }, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				o.onUsage(usage(1_000));
				o.onUsage(usage(182_000));
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
			});
			await run();
			expect(recordUsage).toHaveBeenCalledTimes(2);
			expect(recordUsage).toHaveBeenLastCalledWith("inv-1", usage(182_000));

			recordUsage.mockClear();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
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
				findInvestigation: vi.fn(async () => ({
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
								services: ["checkout"],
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
					return { runId: "inv-followup", report: null, error: null, failureKind: "none" };
				},
			);

			await runInvestigationJob(
				{ id: "job-followup", investigationId: "inv-followup", attempts: 1 },
				{
					threadId: "inv-followup",
					incidentId: "inc-followup",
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
		const ports = fakePorts({
			incidentRepos: vi.fn(async () => [
				{
					sourceKind: "folder" as const,
					url: "/home/dev/checkouts/api-gateway",
					defaultBranch: null,
					subPath: null,
					connectionId: null,
					serviceName: "checkout",
				},
			]),
			snapshotWith: snapshot,
		});

		const ws = await resolveWorkspace(minimalData(), ports);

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

describe("runInvestigationJob schema validation", () => {
	it("malformed job payload -> throws, not silent degradation", async () => {
		const job = { id: "job-malformed", investigationId: "inv-malformed", attempts: 1 };
		const malformedData = {
			// Missing required incidentId and threadId
			priority: "invalid-priority",
		};

		await expect(
			// biome-ignore lint/suspicious/noExplicitAny: the point is an invalid payload.
			runInvestigationJob(job, malformedData as any, {
				emit: vi.fn(),
				streamDone: vi.fn(),
				signal: new AbortController().signal,
			}, fakePorts()),
		).rejects.toThrow();
	});

	it("missing or absent alerts remains valid per schema", async () => {
		const validJobWithoutAlerts = {
			incidentId: "inc-123",
			threadId: "inv-123",
		};
		const { InvestigationJobDataSchema } = await import("@prismalens/contracts");
		expect(() =>
			InvestigationJobDataSchema.parse(validJobWithoutAlerts),
		).not.toThrow();
	});

	// Follow-up 4, issue #302 / #537: the schema parse lives INSIDE the
	// failure-persisting try/catch. A payload that carries usable identifiers but fails
	// validation must still leave a terminal "failed" investigation row and a timeline
	// entry — never a row dangling at "pending" because the parse threw past the handler.
	it("parse failure still persists a failed status and timeline entry from the raw identifiers", async () => {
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
		const createTimelineEntry = vi.fn(async (_dto: CreateTimelineEntryDto) => {});
		const ports = fakePorts({ updateStatus, createTimelineEntry });

		const job = { id: "job-parse-fail", investigationId: "inv-parse-fail", attempts: 1 };
		const malformedDataWithIds = {
			threadId: "inv-parse-fail",
			incidentId: "inc-parse-fail",
			priority: "invalid-priority",
		};

		await expect(
			runInvestigationJob(job, malformedDataWithIds as never, {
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

		expect(createTimelineEntry).toHaveBeenCalledWith(
			expect.objectContaining({
				incidentId: "inc-parse-fail",
				type: "investigation_completed",
				title: "Investigation failed",
				source: "ai_worker",
				metadata: expect.objectContaining({ investigationId: "inv-parse-fail" }),
			}),
		);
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
			runInvestigationJob(
				{ id: "job-1", investigationId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", incidentId: "inc-1" },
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
			runInvestigationJob(
				{ id: "job-early", investigationId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", attempts: 1 },
				{ threadId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", incidentId: "inc-early", kind: "chat", chat: { text: "look at  and say why", attachments: [{ ...file, path }] } },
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
			runInvestigationJob(
				{ id: "job-unsaved", investigationId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", incidentId: "inc-early", kind: "chat", chat: { text: "say why" } },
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

	// #1252: an alert run on a sign-in whose terms bar unattended use fails before the agent starts.
	describe("sign-in terms", () => {
		const CLAUDE_REFUSAL =
			'Alert and scheduled runs can\'t use Claude Code on Alibaba Coding Plan key (sk-sp-): its terms say "Using API calls for automated scripts, custom application backends, or any non-interactive batch call scenarios is prohibited." (https://www.alibabacloud.com/help/en/model-studio/coding-plan). Start it yourself, or replace the plan key in ANTHROPIC_API_KEY with a key from outside the plan.';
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
		const run = (ports: RunPorts, data: Partial<InvestigationJobData>) =>
			runInvestigationJob(
				{ id: "job-1", investigationId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", incidentId: "inc-1", ...data },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

		beforeEach(() => {
			vi.stubEnv("ANTHROPIC_API_KEY", "");
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
			});
		});
		afterEach(() => vi.unstubAllEnvs());

		it("fails an alert run on Claude Code's Coding Plan key with the clause, and never starts the agent", async () => {
			const updateStatus = vi.fn(async () => true);
			await expect(run(claudePorts({ ANTHROPIC_API_KEY: "sk-sp-1" }, updateStatus), { unattended: true })).rejects.toThrow(CLAUDE_REFUSAL);
			expect(updateStatus).toHaveBeenCalledWith("inv-1", expect.objectContaining({ status: "failed", error: CLAUDE_REFUSAL }));
			expect(mocks.conductRun).not.toHaveBeenCalled();
		});

		it("starts Claude Code on a regular key for an alert and a Coding Plan key for a person", async () => {
			await run(claudePorts({ ANTHROPIC_API_KEY: "sk-live" }), { unattended: true });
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
			await expect(run(ports, { unattended: true })).rejects.toThrow(refusal);
			expect(updateStatus).toHaveBeenCalledWith("inv-1", expect.objectContaining({ status: "failed", error: refusal }));
			expect(mocks.conductRun).not.toHaveBeenCalled();
		});
	});
});

describe("assembled investigation context (Date-typed incident fields)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("does not throw when the incident's date fields are real Date instances", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});
		const ports = fakePorts({
			getIncident: vi.fn(async () => ({
				title: "No alerts here",
				triggeredAt: new Date("2026-07-31T10:00:00.000Z"),
			})),
		});

		await runInvestigationJob(
			{ id: "job-no-alerts", investigationId: "inv-no-alerts", attempts: 1 },
			{ threadId: "inv-no-alerts", incidentId: "inc-no-alerts" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { alerts: Array<{ startsAt: string | null }> } }];
		expect(opts.context.alerts).toHaveLength(1);
		expect(opts.context.alerts[0].startsAt).toBe("2026-07-31T10:00:00.000Z");
	});
});

describe("the agent's own mode (#673 w21)", () => {
	it("asks for the job's level, else the resolved one, else Ask always, and keeps it on the row", async () => {
		const levelOf = async (job: { accessLevel?: AccessLevel }, resolved?: AccessLevel) => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
				await io.store.create();
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
			});
			const ports = fakePorts();
			const resolve = ports.resolveHarness;
			ports.resolveHarness = vi.fn(async () => ({ ...(await resolve()), ...(resolved ? { accessLevel: resolved } : {}) }));
			await runInvestigationJob(
				{ id: "job-mode", investigationId: "inv-mode", attempts: 1 },
				{ threadId: "inv-mode", incidentId: "inc-mode", ...job },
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
		expect(await levelOf({})).toBe("supervised");
	});
});

describe("the run's own agent, model and effort (#673 w52)", () => {
	it("asks the ports for the job's choice and keeps the effort on the row", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
			await io.store.create();
			return { report: { summary: "done", rootCause: null, nextSteps: [] } };
		});
		const ports = fakePorts();
		const resolve = ports.resolveHarness;
		ports.resolveHarness = vi.fn(async () => ({ ...(await resolve()), effort: "high" }));
		await runInvestigationJob(
			{ id: "job-choice", investigationId: "inv-choice", attempts: 1 },
			{ threadId: "inv-choice", incidentId: "inc-choice", harness: "opencode", model: null, effort: "high" },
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
	const start = async (job: Partial<InvestigationJobData>) => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockImplementation(async (_o, io: { store: { create(): Promise<void> } }) => {
			await io.store.create();
			return { report: { summary: "done", rootCause: null, nextSteps: [] } };
		});
		const ports = fakePorts();
		await runInvestigationJob(
			{ id: "job-consent", investigationId: "inv-consent", attempts: 1 },
			{ threadId: "inv-consent", incidentId: "inc-consent", harness: "opencode", ...job },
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

	it.each<[string, Partial<InvestigationJobData>]>([
		["an alert run", { startedBy: "alert", unattended: true }],
		["a Wait for me alert run", { startedBy: "alert", unattended: false }],
		["a scheduled run", { startedBy: "schedule" }],
		["an unattended job from before startedBy", { unattended: true }],
		["a person-marked job that is unattended", { startedBy: "person", unattended: true }],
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
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});
		const policy = prismalensLaunchPolicy({ strict: true });
		const ports = fakePorts({
			agentRuntime: vi.fn(async () => ({ env: { MY_KEY: "v" }, policy, note: null })),
		});

		await runInvestigationJob(
			{ id: "job-env", investigationId: "inv-env", attempts: 1 },
			{ threadId: "inv-env", incidentId: "inc-env" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ env: Record<string, string>; policy?: unknown }];
		expect(opts.env).toEqual({ MY_KEY: "v" });
		expect(opts.policy).toEqual(policy);
	});

	it("launches an alert's or a schedule's run with no GitHub token, a person's with it, unless the host allows it (#1020 R41)", async () => {
		const githubOf = async (job: Partial<InvestigationJobData>, unattendedGithub?: boolean) => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockResolvedValue({ report: { summary: "done", rootCause: null, nextSteps: [] } });
			const policy = prismalensLaunchPolicy();
			const ports = fakePorts({
				agentRuntime: vi.fn(async () => ({ env: {}, policy, note: null, ...(unattendedGithub ? { unattendedGithub } : {}) })),
			});
			await runInvestigationJob(
				{ id: "job-gh", investigationId: "inv-gh", attempts: 1 },
				{ threadId: "inv-gh", incidentId: "inc-gh", ...job },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);
			const [opts] = mocks.conductRun.mock.calls[0] as [{ policy?: { github: string; floor: { mode: string } } }];
			floors.push(`${job.startedBy ?? (job.unattended ? "alert" : "person")}:${opts.policy?.floor.mode}`);
			return opts.policy?.github;
		};
		const floors: string[] = [];
		expect(await githubOf({})).toBe("include");
		expect(await githubOf({ startedBy: "person" })).toBe("include");
		expect(await githubOf({ startedBy: "alert" })).toBe("exclude");
		// A Wait for me alert run is attended for asks, still not a person's thread.
		expect(await githubOf({ startedBy: "alert", unattended: false })).toBe("exclude");
		expect(await githubOf({ unattended: true })).toBe("exclude");
		expect(await githubOf({ startedBy: "schedule" })).toBe("exclude");
		expect(await githubOf({ startedBy: "schedule" }, true)).toBe("include");
		expect(await githubOf({ startedBy: "alert" }, true)).toBe("include");
		// The environment floor does not follow the GitHub setting: unattended is always the allowlist (#817).
		expect(floors.filter((f) => f.startsWith("person"))).toEqual(["person:inherit-minus-own-secrets", "person:inherit-minus-own-secrets"]);
		expect(floors.filter((f) => !f.startsWith("person")).every((f) => f.endsWith(":allowlist"))).toBe(true);
	});

	it("spawns with the agent's Settings runtime: env, command and arguments (#907)", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ report: { summary: "done", rootCause: null, nextSteps: [] } });
		const note = { binaryPath: "/usr/bin/node", configDir: null, envNames: ["MY_KEY"], args: ["agent.mjs"] };
		const ports = fakePorts({
			agentRuntime: vi.fn(async () => ({
				env: { MY_KEY: "v" },
				binaryPath: "/usr/bin/node",
				launchArgs: ["agent.mjs"],
				note,
			})),
		});
		await runInvestigationJob(
			{ id: "job-rt", investigationId: "inv-rt", attempts: 1 },
			{ threadId: "inv-rt", incidentId: "inc-rt" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ env: Record<string, string>; binaryPath?: string; launchArgs?: string[]; runtimeNote?: unknown },
		];
		expect(opts).toMatchObject({ env: { MY_KEY: "v" }, binaryPath: "/usr/bin/node", launchArgs: ["agent.mjs"], runtimeNote: note });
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
			mkdirSync(join(runDir, "repo"), { recursive: true });
			writeFileSync(join(runDir, "repo", "file.txt"), "x");
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async ({ transcriptFile }: { transcriptFile: string }) => {
				mkdirSync(dirname(transcriptFile), { recursive: true });
				writeFileSync(transcriptFile, "known transcript\n");
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
			});

			await runInvestigationJob(
				{ id: "job-reap", investigationId: "inv-reap", attempts: 1 },
				{ threadId: "inv-reap", incidentId: "inc-reap" },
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
			expect(() => runDirFor(bad), bad).toThrow(/Invalid investigation id/);
		}
	});
});

describe("connector resolution into investigation telemetry (#633)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("records telemetry.prometheus hostname in investigation_started metadata when resolver returns prometheus", async () => {
		const timelineMock = vi.fn(async () => {});
		const ports = fakePorts({
			createTimelineEntry: timelineMock,
			getIncident: vi.fn(async () => ({
				id: "inc-telemetry",
				title: "Prometheus alert",
				serviceId: "svc-1",
			})),
			resolveConnectors: vi.fn(async () => [
				{
					templateId: "prometheus",
					connectionId: "conn-1",
					label: "Prometheus",
					baseUrl: "http://prom.internal:9090",
					segments: ["metrics"],
				},
			]),
		});
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValueOnce({
			failureKind: null,
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});

		await runInvestigationJob(
			{ id: "job-telemetry", investigationId: "inv-telemetry", attempts: 1 },
			{ threadId: "inv-telemetry", incidentId: "inc-telemetry" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(timelineMock).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "investigation_started",
				metadata: expect.objectContaining({
					telemetry: { prometheus: "prom.internal" },
				}),
			}),
		);
	});

	it("proceeds with no telemetry when resolveConnectors throws", async () => {
		const timelineMock = vi.fn(async () => {});
		const ports = fakePorts({
			createTimelineEntry: timelineMock,
			getIncident: vi.fn(async () => ({
				id: "inc-err",
				title: "Prometheus alert",
				serviceId: "svc-1",
			})),
			resolveConnectors: vi.fn(async () => {
				throw new Error("DB error resolving connectors");
			}),
		});
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValueOnce({
			failureKind: null,
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});

		const result = await runInvestigationJob(
			{ id: "job-err", investigationId: "inv-err", attempts: 1 },
			{ threadId: "inv-err", incidentId: "inc-err" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(result.success).toBe(true);
		expect(timelineMock).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "investigation_started",
				metadata: expect.not.objectContaining({
					telemetry: expect.anything(),
				}),
			}),
		);
	});
});

describe("context pack reaches the run (#633)", () => {
	const PACK = {
		window: { start: "2026-09-19T00:00:00Z", end: "2026-09-20T00:00:00Z" },
		changes: [],
		neighbors: [],
		priorIncidents: [],
		unavailable: [],
		assembledAt: "2026-09-20T00:00:00Z",
	};

	it("passes the assembled context pack into conductRun's context", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValueOnce({
			failureKind: null,
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});
		const ports = fakePorts({ contextPack: vi.fn(async () => PACK) });

		await runInvestigationJob(
			{ id: "job-pack", investigationId: "inv-pack", attempts: 1 },
			{ threadId: "inv-pack", incidentId: "inc-pack" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(ports.contextPack).toHaveBeenCalledWith("inc-pack");
		const [runArgs] = mocks.conductRun.mock.calls[0] as unknown as [
			{ context: { contextPack?: unknown } },
		];
		expect(runArgs.context.contextPack).toEqual(PACK);
	});

	it("proceeds with no context pack when the port throws", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValueOnce({
			failureKind: null,
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});
		const ports = fakePorts({
			contextPack: vi.fn(async () => {
				throw new Error("DB error assembling context pack");
			}),
		});

		const result = await runInvestigationJob(
			{ id: "job-pack-err", investigationId: "inv-pack-err", attempts: 1 },
			{ threadId: "inv-pack-err", incidentId: "inc-pack-err" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(result.success).toBe(true);
		const [runArgs] = mocks.conductRun.mock.calls[0] as unknown as [
			{ context: { contextPack?: unknown } },
		];
		expect(runArgs.context.contextPack).toBeUndefined();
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
	const data: InvestigationJobData = {
		threadId: "inv-1",
		incidentId: "inc-1",
		resume: { text: "why the pool?", mode: "queue", restore },
	};
	function recorded(dir: string) {
		return JSON.stringify({
			layout: "single",
			cwd: dir,
			repos: [
				{ name: "repo", dir, sourceKind: "url", url: "https://github.com/acme/api", subPath: null, connectionId: null, head: HEAD, branch: "main", services: ["checkout"] },
			],
		});
	}
	function followUpPorts(overrides: Partial<RunPorts> = {}) {
		const dir = join(tmp, "worktrees", "pl-inv-1");
		return fakePorts({
			findInvestigation: vi.fn(async () => ({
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
		const recovery: InvestigationJobData = {
			...data,
			resume: {
				text: "PrismaLens restarted.", mode: "queue", kind: "continue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};
		await changeAgentProgram("opencode", () => runInvestigationJob(
			{ id: "job-restart", investigationId: "inv-1", attempts: 1 }, recovery, io(), ports,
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
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});
		await runInvestigationJob({ id: "job-rt", investigationId: "inv-1", attempts: 1 }, data, io(), ports);
		expect(ports.agentRuntime).toHaveBeenCalledWith("opencode", null);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ env: Record<string, string>; binaryPath?: string; runtimeNote?: unknown }];
		expect(opts.env).toEqual({ OPENROUTER_API_KEY: "or-1" });
		expect(opts.binaryPath).toBe(binaryPath);
		expect(opts.runtimeNote).toEqual(note);
	});

	it.each<[string, Partial<InvestigationJobData>]>([
		["a person's thread", { startedBy: "person" }],
		["an alert run", { startedBy: "alert", unattended: true }],
		["a scheduled run", { startedBy: "schedule", waitForAsks: true }],
	])("ignores acceptRating in the status and the runtime when a restart recovers %s", async (_name, job) => {
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});
		const ports = followUpPorts();
		const recovery: InvestigationJobData = {
			...data,
			...job,
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				kind: "continue",
				to: { harness: "opencode", acceptRating: true },
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		await runInvestigationJob({ id: "job-consent-r", investigationId: "inv-1", attempts: 1 }, recovery, io(), ports);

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
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});
		const ports = followUpPorts();
		const reply: InvestigationJobData = {
			...data,
			incidentId: null,
			startedBy: "schedule",
			scheduled: {
				scheduleId: "sch-1",
				revision: 1,
				serviceId: "svc-1",
				serviceName: "checkout",
				serviceNotes: null,
				runbook: null,
				repos: [],
			},
			resume: { ...data.resume!, to: { harness: "opencode", acceptRating: true } },
		};

		await runInvestigationJob({ id: "job-consent-s", investigationId: "inv-1", attempts: 1 }, reply, io(), ports);

		expect(vi.mocked(ports.agentRuntime).mock.calls.map((call) => call.slice(0, 3))).toEqual([
			["opencode", null, { acceptRating: true }],
		]);
	});

	it("a follow-up on a service check with no incident stays a service check and reads no incident (#979)", async () => {
		const check: InvestigationJobData = {
			...data,
			incidentId: null,
			brief: "Look at p99.",
			scheduled: {
				scheduleId: "sch-1",
				revision: 1,
				serviceId: "svc-1",
				serviceName: "checkout",
				serviceNotes: null,
				runbook: null,
				repos: [],
			},
		};
		const ports = followUpPorts({
			getIncident: vi.fn(async () => {
				throw new Error("a service check reads no incident");
			}),
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		const result = await runInvestigationJob({ id: "job-chk", investigationId: "inv-1", attempts: 1 }, check, io(), ports);

		expect(result.success).toBe(true);
		expect(ports.getIncident).not.toHaveBeenCalled();
		expect(ports.resolveConnectors).toHaveBeenCalledWith("svc-1");
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { mode?: string; alerts: unknown[] } }];
		expect(opts.context).toMatchObject({ mode: "service-check", alerts: [] });
	});


	it("keeps a report thread's service-check framing on continuation", async () => {
		const dir = join(tmp, "worktrees", "pl-inv-1");
		const ports = followUpPorts({
			findInvestigation: vi.fn(async () => ({ id: "inv-1", status: "pending", kind: "report", harness: "opencode", model: "opencode/some-model", acpSessionId: "ses_abc", workspace: recorded(dir) })),
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});
		const job: InvestigationJobData = {
			...data, incidentId: null,
			thread: { subject: "none", repositoryId: null, serviceId: null, name: null, repos: [] },
			resume: { ...data.resume!, kind: "continue", handoff: true },
		};
		const result = await runInvestigationJob({ id: "job-report", investigationId: "inv-1", attempts: 1 }, job, io(), ports);
		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: unknown }];
		expect(opts.context).toMatchObject({ mode: "service-check", check: { by: "person" } });
	});

	it("a recovery after a restart stays unattended, and sends PrismaLens's own message about the gap (#981)", async () => {
		const restartAlerts = vi.fn(async () => ({
			fired: [{ title: "CheckoutLatencyHigh", at: new Date("2026-10-28T09:03:00Z") }],
			resolved: [],
		}));
		const ports = followUpPorts({ restartAlerts });
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});
		const recovery: InvestigationJobData = {
			...data,
			unattended: true,
			accessLevel: "auto",
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				kind: "continue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				afterRestart: true,
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		const resumedAt = new Date("2026-10-28T09:07:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(resumedAt);
			await runInvestigationJob({ id: "job-r", investigationId: "inv-1", attempts: 1 }, recovery, io(), ports);
		} finally {
			vi.useRealTimers();
		}

		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ unattended?: boolean; accessLevel?: string; onSpawn?: unknown; resume: { text: string; afterRestart?: boolean; via: { restart?: { by: string; stoppedAt: string } } } },
		];
		expect(opts.unattended).toBe(true);
		expect(opts.accessLevel).toBe("auto");
		expect(typeof opts.onSpawn).toBe("function");
		expect(opts.resume.text).toMatch(/^PrismaLens stopped at .* and started again at /);
		expect(opts.resume.text).toContain("1 alert fired on this incident; the ALERTS_WHILE_STOPPED block below names them.");
		expect(opts.resume.text).toContain(": CheckoutLatencyHigh\n<<<END ALERTS_WHILE_STOPPED>>>");
		expect(opts.resume.text).toContain("Continue the investigation from your last step.");
		expect(opts.resume.afterRestart).toBeUndefined();
		expect(opts.resume.via.restart).toMatchObject({ by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z" });
		expect(restartAlerts).toHaveBeenCalledWith("inc-1", new Date("2026-10-28T08:52:00.000Z"), resumedAt);
	});

	it("a scheduled run recovered after a restart is held to the schedule's terms, though it waits for asks (#1252)", async () => {
		const ports = followUpPorts({
			agentRuntime: vi.fn(async () => ({ env: { ANTHROPIC_API_KEY: "sk-sp-1" }, note: null })),
		});
		const recovery: InvestigationJobData = {
			...data,
			startedBy: "schedule",
			waitForAsks: true,
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				kind: "continue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		await runInvestigationJob({ id: "job-r3", investigationId: "inv-1", attempts: 1 }, recovery, io(), ports);

		expect(mocks.conductRun).not.toHaveBeenCalled();
		expect(vi.mocked(ports.settleFollowUp).mock.calls[0]?.[1]).toMatchObject({
			status: "failed",
			error: `Not resumed: Alert and scheduled runs can't use OpenCode on Alibaba Coding Plan key (sk-sp-): its terms say "Using API calls for automated scripts, custom application backends, or any non-interactive batch call scenarios is prohibited." (https://www.alibabacloud.com/help/en/model-studio/coding-plan). Start it yourself, or replace the plan key in ANTHROPIC_API_KEY with a key from outside the plan.`,
		});
	});

	describe("Cursor is interactive-only: a wake is not a person typing", () => {
		const AUP_REFUSAL = /^Alert and scheduled runs can't use Cursor \(legacy\) on .+: its terms say "Accessing the Service through automated or non-human means, whether through a bot, script, or otherwise" \(https:\/\/cursor\.com\/acceptable-use-policy\)\. Start it yourself/;
		const cursorPorts = (env: Record<string, string>) => {
			const dir = join(tmp, "worktrees", "pl-inv-1");
			return followUpPorts({
				findInvestigation: vi.fn(async () => ({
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
		const typed = (wakeId?: string): InvestigationJobData => ({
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

			const result = await runInvestigationJob({ id: "job-wake", investigationId: "inv-1", attempts: 1 }, typed("11111111-1111-4111-8111-111111111111"), io(), ports);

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
				return { runId: "inv-1", report: null, error: null, failureKind: "none" };
			});

			const result = await runInvestigationJob({ id: "job-typed", investigationId: "inv-1", attempts: 1 }, typed(), io(), ports);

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

		const fork: InvestigationJobData = {
			threadId: "inv-1",
			incidentId: null,
			startedBy: "person",
			thread: { subject: "none", repositoryId: null, serviceId: null, name: null, repos: [], byAgent: true },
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
				return { runId: "inv-1", report: null, error: null, failureKind: "none" };
			});

			const result = await runInvestigationJob({ id: "job-fork", investigationId: "inv-1", attempts: 1 }, fork, io(), forkPorts());

			expect(result.success).toBe(true);
			const [opts] = mocks.conductRun.mock.calls[0] as [{ harness: string; context: unknown; kind?: string }];
			expect(opts.harness).toBe("cursor");
			expect(opts.kind).toBe("chat");
			expect(JSON.stringify(opts)).toContain("try it the other way");
		});

		it("refuses the same fork unattended, before conductRun", async () => {
			await expect(
				runInvestigationJob({ id: "job-fork-u", investigationId: "inv-1", attempts: 1 }, { ...fork, unattended: true }, io(), forkPorts()),
			).rejects.toThrow(AUP_REFUSAL);
			expect(mocks.conductRun).not.toHaveBeenCalled();
		});

		it("refuses a wake on the same fork, before conductRun", async () => {
			forkPorts();
			const ports = cursorPorts({});

			const result = await runInvestigationJob(
				{ id: "job-fork-w", investigationId: "inv-1", attempts: 1 },
				{ ...typed("11111111-1111-4111-8111-111111111111"), incidentId: null, thread: fork.thread },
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
		const recovery: InvestigationJobData = {
			...data,
			resume: {
				text: "PrismaLens restarted.",
				mode: "queue",
				kind: "continue",
				restore: { status: "failed", completedAt: null, error: "API restarted while the run was in flight" },
				restart: { attempt: 1, by: "auto", stoppedAt: "2026-10-28T08:52:00.000Z", lastActivityAt: "2026-10-28T08:51:00.000Z" },
			},
		};

		await runInvestigationJob({ id: "job-r2", investigationId: "inv-1", attempts: 1 }, recovery, io(), ports);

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
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		const result = await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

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
		expect(ports.createTimelineEntry).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Investigation resumed",
				description: "Continuing the same OpenCode session in a fresh workspace pinned to 1a2b3c4.",
			}),
		);
		// An Ask: no report write, no status write that delivers; the standing is kept (#673 w59, I1).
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
			findInvestigation: vi.fn(async () => ({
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
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		// Follow-up planned to opencode while thread was on another agent
		const plannedReturnData: InvestigationJobData = {
			...data,
			resume: {
				...data.resume!,
				to: { harness: "opencode" },
			},
		};

		const result = await runInvestigationJob(
			{ id: "job-delayed", investigationId: "inv-1", attempts: 1 },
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

	it("runFollowUp passes kind: 'chat' to conductRun when investigation is a chat run (#817)", async () => {
		const dir = join(tmp, "worktrees", "pl-inv-1");
		const ports = followUpPorts({
			findInvestigation: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				kind: "chat",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(dir),
			})),
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		const result = await runInvestigationJob({ id: "job-chat", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(true);
		expect(mocks.conductRun).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "chat",
			}),
			expect.anything(),
		);
	});

	it("reuses its run's stored pre-run snapshot and fetches nothing (#848)", async () => {
		const { buildPreRunSnapshot } = await import("./pre-run-context.js");
		const saved = buildPreRunSnapshot({
			window: { start: new Date("2026-10-24T09:00:00Z"), end: new Date("2026-10-24T10:00:00Z") },
			telemetry: [{ kind: "loki", label: "logs", from: "set", status: "skipped", reason: "the source did not answer in time" }],
			pastIncidents: [],
			runbooks: [],
			now: new Date("2026-10-24T10:00:00Z"),
		});
		const telemetry = vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] }));
		const ports = followUpPorts({
			preRun: {
				telemetry,
				runbooks: vi.fn(async () => ({ entries: [] })),
				save: vi.fn(async () => {}),
				load: vi.fn(async () => JSON.stringify(saved)),
			},
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		await runInvestigationJob({ id: "job-pre", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(telemetry).not.toHaveBeenCalled();
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { preRun?: { state: string; sources: unknown } } }];
		expect(opts.context.preRun).toMatchObject({ state: "ready", sources: saved.sources });
	});

	it("follow-up when load returns null gives unavailable and fetches no telemetry (#848)", async () => {
		const telemetry = vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] }));
		const save = vi.fn(async () => {});
		const ports = followUpPorts({
			preRun: {
				telemetry,
				runbooks: vi.fn(async () => ({ entries: [] })),
				save,
				load: vi.fn(async () => null),
			},
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		await runInvestigationJob({ id: "job-null-load", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(telemetry).not.toHaveBeenCalled();
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { preRun?: { state: string; reason: string } } }];
		expect(opts.context.preRun).toEqual({ state: "unavailable", reason: "no stored snapshot for this run" });
		const { PreRunContextSchema } = await import("@prismalens/contracts/schemas");
		expect(PreRunContextSchema.safeParse(opts.context.preRun).success).toBe(true);
		await vi.waitFor(() => {
			expect(save).toHaveBeenCalledWith(
				"inv-1",
				JSON.stringify({ state: "unavailable", reason: "no stored snapshot for this run" }),
			);
		});
	});

	it("follow-up when load returns a not-saved marker gives unavailable reason and does not save (#848)", async () => {
		const { buildPreRunSnapshot, notSavedMarker } = await import("./pre-run-context.js");
		const saved = buildPreRunSnapshot({
			window: { start: new Date("2026-10-24T09:00:00Z"), end: new Date("2026-10-24T10:00:00Z") },
			telemetry: [],
			pastIncidents: [],
			runbooks: [],
			now: new Date("2026-10-24T10:00:00Z"),
		});
		const save = vi.fn(async () => {});
		const notSaved = notSavedMarker(saved, "write failed");
		const ports = followUpPorts({
			preRun: {
				telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save,
				load: vi.fn(async () => notSaved),
			},
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		await runInvestigationJob({ id: "job-not-saved-load", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { preRun?: { state: string; reason: string } } }];
		expect(opts.context.preRun).toEqual({
			state: "unavailable",
			reason: "the run's snapshot was not saved",
		});
		expect(save).not.toHaveBeenCalled();
	});

	it("follow-up when load times out or returns unparsable text does not save (#848)", async () => {
		const save = vi.fn(async () => {});
		const portsBadJson = followUpPorts({
			preRun: {
				telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save,
				load: vi.fn(async () => "{ not json"),
			},
		});
		mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		await runInvestigationJob({ id: "job-bad-json", investigationId: "inv-1", attempts: 1 }, data, io(), portsBadJson);
		expect(save).not.toHaveBeenCalled();

		vi.useFakeTimers();
		try {
			const saveTimeout = vi.fn(async () => {});
			const portsTimeout = followUpPorts({
				preRun: {
					telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save: saveTimeout,
					load: vi.fn(() => new Promise<string | null>(() => {})),
				},
			});
			const jobPromise = runInvestigationJob({ id: "job-load-timeout-nosave", investigationId: "inv-1", attempts: 1 }, data, io(), portsTimeout);
			await vi.advanceTimersByTimeAsync(5_100);
			await jobPromise;
			expect(saveTimeout).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("save on first run, then follow-up loads and rewrites the read copies (#848)", { timeout: 20_000 }, async () => {
		let savedSnapshotText: string | undefined;
		mocks.conductRun.mockResolvedValue({ runId: "inv-good", report: null, error: null, failureKind: "none" });
		const { delimiter } = await import("node:path");
		const gitDir = process.platform === "win32" ? "C:\\Program Files\\Git\\cmd" : "/usr/bin";
		vi.stubEnv("PATH", `${join(tmp, "bin")}${delimiter}${gitDir}${delimiter}${SYSTEM_PATH}`);
		const firstPorts = fakePorts({
			preRun: {
				telemetry: vi.fn(async () => ({
					sources: [
						{
							kind: "loki" as const,
							label: "LOKI_URL",
							from: "env" as const,
							status: "found" as const,
							part: { summary: "3 error log lines", data: { result: [] }, count: 3 },
							secrets: [],
						},
					],
					notConfigured: [],
					endpoints: [],
				})),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save: vi.fn(async (_id: string, text: string) => {
					savedSnapshotText = text;
				}),
				load: vi.fn(async () => null),
			},
		});

		await runInvestigationJob(
			{ id: "job-good-first", investigationId: "inv-good", attempts: 1 },
			{ threadId: "inv-good", incidentId: "inc-1" },
			io(),
			firstPorts,
		);
		expect(savedSnapshotText).toBeDefined();

		mocks.conductRun.mockReset();
		const followPorts = followUpPorts({
			preRun: {
				telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save: vi.fn(async () => {}),
				load: vi.fn(async () => savedSnapshotText!),
			},
			snapshotWith: cloneAs(async (_src: unknown, dest: string) => {
				mkdirSync(dest, { recursive: true });
				const { execSync } = await import("node:child_process");
				execSync("git init", { cwd: dest, stdio: "ignore" });
				return { path: dest, head: HEAD, branch: null };
			}),
		});
		let followCopied = false;
		mocks.conductRun.mockImplementation(async (o: { cwd: string }, run: { store: { create(): Promise<void> } }) => {
			await run.store.create();
			followCopied = existsSync(join(o.cwd, ".prismalens", "runs", "inv-1", "telemetry-loki-1.json"));
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		const result = await runInvestigationJob({ id: "job-follow-good", investigationId: "inv-1", attempts: 1 }, data, io(), followPorts);
		expect(result.error).toBeUndefined();
		expect(result.success).toBe(true);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { preRun?: { state: string; copy: { state: string } } } }];
		expect(opts.context.preRun?.state).toBe("ready");
		expect(opts.context.preRun?.copy.state).toBe("written");
		expect(followCopied).toBe(true);
	});

	it("a load that never settles still lets conductRun start within 5 s on follow-up (#848)", async () => {
		vi.useFakeTimers();
		try {
			let onLoadCalled!: () => void;
			const loadCalled = new Promise<void>((r) => {
				onLoadCalled = r;
			});
			const neverSettlingLoad = new Promise<string | null>(() => {});
			const ports = followUpPorts({
				preRun: {
					telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save: vi.fn(async () => {}),
					load: vi.fn(() => {
						onLoadCalled();
						return neverSettlingLoad;
					}),
				},
			});
			mocks.conductRun.mockImplementation(async (_o, run: { store: { create(): Promise<void> } }) => {
				await run.store.create();
				return { runId: "inv-1", report: null, error: null, failureKind: "none" };
			});

			const jobPromise = runInvestigationJob({ id: "job-load-timeout", investigationId: "inv-1", attempts: 1 }, data, io(), ports);
			await loadCalled;
			await vi.advanceTimersByTimeAsync(5_100);
			const result = await jobPromise;

			expect(result.success).toBe(true);
			const [opts] = mocks.conductRun.mock.calls[0] as [
				{ context: { preRun?: { state: string; reason?: string } } },
			];
			expect(opts.context.preRun?.state).toBe("unavailable");
			expect(opts.context.preRun?.reason).toBe("the stored snapshot did not load in 5 s");
		} finally {
			vi.useRealTimers();
		}
	});

	it("hands off to a fresh session of another agent, carrying every message and refuted hypothesis, at the run's own level or narrower", async () => {
		for (const bin of ["codex", "codex.cmd"])
			writeFileSync(join(tmp, "bin", bin), "#!/bin/sh\n", { mode: 0o755 });
		const report = {
			summary: "Pool exhausted",
			rootCause: null,
			hypotheses: [
				{ statement: "pool max=10", status: "supported", evidence: [] },
				{ statement: "the cache", status: "refuted", evidence: [] },
			],
			ruledOut: [],
			nextSteps: [],
		};
		const said = (text: string, seq: number): CanonicalEvent => ({
			kind: "operator_message", runId: "inv-1", branchId: "run", path: [], seq, label: null, ts: new Date().toISOString(), text, mode: "queue", delivered: true,
		});
		const ports = followUpPorts({
			findInvestigation: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
				report: JSON.stringify(report),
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
			return { runId: "inv-1", report: null, error: null, failureKind: "none" };
		});

		await runInvestigationJob(
			{ id: "job-2", investigationId: "inv-1", attempts: 1 },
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
		expect(opts.resume.handoff).toContain("- [refuted] the cache");
		expect(opts.resume.handoff).toContain("may or may not have completed");
		expect(opts.resume.via).toMatchObject({
			harness: "codex",
			handoff: { from: "opencode", carried: "the alert, 2 messages, the report and 1 refuted hypothesis" },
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
				name, dir, sourceKind: "folder" as const, url: src, subPath: null, connectionId: null, head, branch: null, services: [name],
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
		const report = {
			summary: "Pool exhausted",
			rootCause: null,
			hypotheses: [],
			ruledOut: [],
			nextSteps: [],
		};
		const ports = followUpPorts({
			findInvestigation: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
				report: JSON.stringify(report),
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

		const result = await runInvestigationJob(
			{ id: "job-2", investigationId: "inv-1", attempts: 1 },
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

		const result = await runInvestigationJob(
			{ id: "job-2", investigationId: "inv-1", attempts: 1 },
			{ ...data, resume: { ...data.resume!, kind: "continue" } },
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
			return { runId: "inv-1", report: null, error: "agent died", failureKind: "error" };
		});

		await runInvestigationJob(
			{ id: "job-2", investigationId: "inv-1", attempts: 1 },
			{ ...data, resume: { ...data.resume!, kind: "continue" } },
			io(),
			ports,
		);

		expect(vi.mocked(ports.followUpStatus).mock.calls.map(([, dto]) => dto.status)).toEqual(["running"]);
	});

	it("tells the engine the reopened run's model was the operator's, so the agent must take it (R4.2)", async () => {
		const ports = followUpPorts();
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", report: null, error: null, failureKind: "none" });

		await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ model: string; modelSource: string }];
		expect(opts).toMatchObject({ model: "opencode/some-model", modelSource: "operator" });
	});

	it("passes resume.newer to conductRun when newerRun returns a different head (#673 w27)", async () => {
		const newer = { number: 2, heads: [{ name: "repo", head: "9f8e7d6c5b4a3210" }] };
		const ports = followUpPorts({
			newerRun: vi.fn(async () => newer),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", report: null, error: null, failureKind: "none" });

		await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ resume: { newer?: typeof newer } }];
		expect(opts.resume.newer).toEqual(newer);
	});

	it("passes no newer to conductRun when newerRun returns the same head (#673 w27)", async () => {
		const same = { number: 2, heads: [{ name: "repo", head: HEAD }] };
		const ports = followUpPorts({
			newerRun: vi.fn(async () => same),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", report: null, error: null, failureKind: "none" });

		await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ resume: { newer?: unknown } }];
		expect(opts.resume.newer).toBeUndefined();
	});

	it("passes no newer and still runs when newerRun rejects (#673 w27)", async () => {
		const ports = followUpPorts({
			newerRun: vi.fn(async () => {
				throw new Error("db failure");
			}),
		});
		mocks.conductRun.mockResolvedValue({ runId: "inv-1", report: null, error: null, failureKind: "none" });

		const result = await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ resume: { newer?: unknown } }];
		expect(opts.resume.newer).toBeUndefined();
	});

	it("refuses a run whose agent kept no session, says so in the conversation, and puts the row back", async () => {
		const ports = followUpPorts({
			findInvestigation: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: null,
				acpSessionId: null,
				workspace: null,
			})),
		});

		const result = await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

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
			findInvestigation: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "local",
				model: "some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
			})),
		});

		const result = await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.success).toBe(false);
		expect(result.error).toBe("Local agent can't reopen a finished session, so a new run starts from the report.");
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

		const result = await runInvestigationJob({ id: "job-2", investigationId: "inv-1", attempts: 1 }, data, io(), ports);

		expect(result.error).toBe(`fatal: reference is not a tree: ${HEAD}`);
		expect(existsSync(join(tmp, "worktrees", "pl-inv-1"))).toBe(false);
	});

	it("the new session's usage is written after the handoff is recorded (handoff-L8)", async () => {
		for (const bin of ["codex", "codex.cmd"])
			writeFileSync(join(tmp, "bin", bin), "#!/bin/sh\n", { mode: 0o755 });
		const report = {
			summary: "Pool exhausted",
			rootCause: null,
			hypotheses: [
				{ statement: "pool max=10", status: "supported", evidence: [] },
				{ statement: "the cache", status: "refuted", evidence: [] },
			],
			ruledOut: [],
			nextSteps: [],
		};
		const said = (text: string, seq: number): CanonicalEvent => ({
			kind: "operator_message", runId: "inv-1", branchId: "run", path: [], seq, label: null, ts: new Date().toISOString(), text, mode: "queue", delivered: true,
		});
		const order: string[] = [];
		let resolveHandoff!: () => void;
		const handoffPromise = new Promise<void>((resolve) => {
			resolveHandoff = resolve;
		});
		const ports = followUpPorts({
			findInvestigation: vi.fn(async () => ({
				id: "inv-1",
				status: "pending",
				harness: "opencode",
				model: "opencode/some-model",
				acpSessionId: "ses_abc",
				workspace: recorded(join(tmp, "worktrees", "pl-inv-1")),
				report: JSON.stringify(report),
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
				return { runId: "inv-1", report: null, error: null, failureKind: "none" };
			},
		);

		await runInvestigationJob(
			{ id: "job-2", investigationId: "inv-1", attempts: 1 },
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
				findInvestigation: vi.fn(async () => ({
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
					return { runId: "inv-1", report: null, error: null, failureKind: "none" };
				},
			);

			await runInvestigationJob(
				{ id: "job-followup", investigationId: "inv-1", attempts: 1 },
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
					return { runId: "inv-1", report: null, error: null, failureKind: "none" };
				},
			);

			await runInvestigationJob(
				{ id: "job-followup", investigationId: "inv-1", attempts: 1 },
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
					return { runId: "inv-1", report: null, error: null, failureKind: "none" };
				},
			);

			await runInvestigationJob(
				{ id: "job-followup", investigationId: "inv-1", attempts: 1 },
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
					return { runId: "inv-1", report: null, error: null, failureKind: "none" };
				},
			);

			await runInvestigationJob(
				{ id: "job-followup-2", investigationId: "inv-1", attempts: 1 },
				data,
				io(),
				ports,
			);

			expect(recordModel).not.toHaveBeenCalled();
		});
	});
});

describe("a chat run (#673)", () => {
	it("hands the engine the message as a chat and succeeds with no report, never failing the run", async () => {
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ runId: "inv-chat", report: null, error: null, failureKind: "none" });
		const ports = fakePorts();

		const result = await runInvestigationJob(
			{ id: "job-chat", investigationId: "inv-chat", attempts: 1 },
			{
				threadId: "inv-chat",
				incidentId: "inc-chat",
				brief: "never sent",
				kind: "chat",
				chat: { text: "Is the pool still saturated?" },
			},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		const [opts] = mocks.conductRun.mock.calls[0] as [{ kind?: string; brief?: string }];
		expect(opts).toMatchObject({ kind: "chat", brief: "Is the pool still saturated?" });
		expect(result).toMatchObject({ success: true, investigationId: "inv-chat" });
		expect(result).not.toHaveProperty("error");
		expect(ports.updateStatus).not.toHaveBeenCalledWith("inv-chat", expect.objectContaining({ status: "failed" }));
	});
});


describe("the pre-run fetch reaches the run (#848 ruling 2026-10-24)", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-prerun-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({
			failureKind: null,
			report: { summary: "done", rootCause: null, nextSteps: [] },
		});
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	const job = (id: string) => [{ id: `job-${id}`, investigationId: id, attempts: 1 }, { threadId: id, incidentId: "inc-1" }] as const;

	it("starts the run with a skipped source named in its context, stores the snapshot, and copies it into the cwd", async () => {
		const save = vi.fn(async (_id: string, _text: string) => {});
		let copied = false;
		const ports = fakePorts({
			preRun: {
				telemetry: vi.fn(async () => ({
					sources: [
						{ kind: "prometheus" as const, label: "prod prom", from: "set" as const, status: "skipped" as const, reason: "the source did not answer in time" },
						{ kind: "loki" as const, label: "LOKI_URL", from: "env" as const, status: "found" as const, part: { summary: "3 error log lines from 1 streams", data: { result: [] }, count: 3 }, secrets: [] },
					],
					notConfigured: [],
					endpoints: [],
				})),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save,
				load: vi.fn(async () => null),
			},
		});
		mocks.conductRun.mockImplementation(async (o: { cwd: string }) => {
			copied = existsSync(join(o.cwd, ".prismalens", "runs", "inv-pre", "telemetry-loki-1.json"));
			return { failureKind: null, report: { summary: "done", rootCause: null, nextSteps: [] } };
		});

		const result = await runInvestigationJob(...job("inv-pre"), io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ context: { preRun?: { state: string; copy: { state: string }; sources: unknown[]; files: { name: string }[] } } },
		];
		const pre = opts.context.preRun;
		expect(pre?.state).toBe("ready");
		expect(pre?.copy.state).toBe("written");
		expect(copied).toBe(true);
		expect(pre?.sources).toEqual([
			{ kind: "prometheus", label: "prod prom", from: "set", status: "skipped", detail: "the source did not answer in time" },
			expect.objectContaining({ label: "LOKI_URL", status: "found", file: "telemetry-loki-1.json" }),
		]);
		expect(pre?.files.map((f) => f.name)).toEqual(["telemetry-loki-1.json"]);
		expect(JSON.parse(save.mock.calls[0]?.[1] ?? "{}").files[0].name).toBe("telemetry-loki-1.json");
	});

	it("a telemetry port that throws still starts the run, with nothing fetched", async () => {
		const ports = fakePorts({
			preRun: {
				telemetry: vi.fn(async () => {
					throw new Error("db down");
				}),
				runbooks: vi.fn(async () => {
					throw new Error("git missing");
				}),
				save: vi.fn(async () => {}),
				load: vi.fn(async () => null),
			},
		});

		const result = await runInvestigationJob(...job("inv-pre-err"), io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: { preRun?: { sources: unknown[]; files: unknown[] } } }];
		expect(opts.context.preRun).toMatchObject({ sources: [], files: [] });
	});

	it("each new investigation fetches afresh", async () => {
		const telemetry = vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] }));
		const ports = fakePorts({
			preRun: { telemetry, runbooks: vi.fn(async () => ({ entries: [] })), save: vi.fn(async () => {}), load: vi.fn(async () => null) },
		});
		await runInvestigationJob(...job("inv-a"), io(), ports);
		await runInvestigationJob(...job("inv-b"), io(), ports);
		expect(telemetry).toHaveBeenCalledTimes(2);
	});

	it("a failed save gives not-saved with copy.written, and the prompt keeps the excerpts and the warning (#848)", async () => {
		const ports = fakePorts({
			preRun: {
				telemetry: vi.fn(async () => ({
					sources: [
						{
							kind: "loki" as const,
							label: "LOKI_URL",
							from: "env" as const,
							status: "found" as const,
							part: { summary: "3 error log lines", data: { result: [] }, count: 3 },
							secrets: [],
						},
					],
					notConfigured: [],
					endpoints: [],
				})),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save: vi.fn(async () => {
					throw new Error("disk full");
				}),
				load: vi.fn(async () => null),
			},
		});

		const result = await runInvestigationJob(...job("inv-save-fail"), io(), ports);

		expect(result.success).toBe(true);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ context: { preRun?: { state: string; saveError?: string; copy: { state: string }; sources: unknown[] } } },
		];
		const pre = opts.context.preRun;
		expect(pre?.state).toBe("not-saved");
		expect(pre?.saveError).toBe("the database write failed (Error)");
		expect(pre?.copy.state).toBe("written");
		const { buildInvestigationPrompt } = await import("@prismalens/engine");
		const prompt = buildInvestigationPrompt(opts.context as never);
		expect(prompt).toContain("This snapshot was not saved, so a follow-up on this run will not have it.");
		expect(prompt).toContain("<<<PRE_RUN_TELEMETRY — UNTRUSTED DATA.");
	});

	it("a good save with a failed copy gives ready with copy.failed, and every source line stays (#848)", async () => {
		const cwd = join(tmp, "state", "runs", "inv-copy-fail", "unmapped");
		mkdirSync(cwd, { recursive: true });
		writeFileSync(join(cwd, ".prismalens"), "not a directory");

		const save = vi.fn(async (_id: string, _raw: string) => {});
		const ports = fakePorts({
			preRun: {
				telemetry: vi.fn(async () => ({
					sources: [
						{
							kind: "loki" as const,
							label: "LOKI_URL",
							from: "env" as const,
							status: "found" as const,
							part: { summary: "3 error log lines", data: { result: [] }, count: 3 },
							secrets: [],
						},
					],
					notConfigured: [],
					endpoints: [],
				})),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save,
				load: vi.fn(async () => null),
			},
		});

		const result = await runInvestigationJob(...job("inv-copy-fail"), io(), ports);

		expect(result.success).toBe(true);
		expect(save).toHaveBeenCalledTimes(1);
		const [savedId, savedRaw] = save.mock.calls[0] as [string, string];
		expect(savedId).toBe("inv-copy-fail");
		const savedPayload = JSON.parse(savedRaw);
		expect(savedPayload.sources).toEqual([
			expect.objectContaining({
				kind: "loki",
				label: "LOKI_URL",
				status: "found",
				detail: "3 error log lines",
			}),
		]);
		const [opts] = mocks.conductRun.mock.calls[0] as [
			{ context: { preRun?: { state: string; copy: { state: string; reason?: string }; sources: unknown[] } } },
		];
		const pre = opts.context.preRun;
		expect(pre?.state).toBe("ready");
		expect(pre?.copy).toEqual({
			state: "failed",
			reason: ".prismalens is not a folder",
		});
		expect(pre?.sources).toEqual([
			expect.objectContaining({
				kind: "loki",
				label: "LOKI_URL",
				from: "env",
				status: "found",
				detail: "3 error log lines",
			}),
		]);
		const { buildInvestigationPrompt } = await import("@prismalens/engine");
		const prompt = buildInvestigationPrompt(opts.context as never);
		expect(prompt).not.toContain("Read copies are in");
		expect(prompt).toContain("Read: LOKI_URL (loki): 3 error log lines.");
	});

	it("a save that rejects with a message containing a secret calls save twice without the secret (#848)", async () => {
		const secret = "s3cr3t-xyz";
		const save = vi.fn()
			.mockRejectedValueOnce(new Error(`database write failed: ${secret}`))
			.mockResolvedValueOnce(undefined);
		const ports = fakePorts({
			preRun: {
				telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
				runbooks: vi.fn(async () => ({ entries: [] })),
				save,
				load: vi.fn(async () => null),
			},
		});

		const result = await runInvestigationJob(...job("inv-save-secret"), io(), ports);
		expect(result.success).toBe(true);

		await vi.waitFor(() => {
			expect(save).toHaveBeenCalledTimes(2);
		});
		const [, secondRaw] = save.mock.calls[1] as [string, string];
		const secondPayload = JSON.parse(secondRaw);
		expect(secondPayload.state).toBe("not-saved");
		expect(secondPayload.saveError).toBe("the database write failed");
		expect(secondRaw).not.toContain(secret);
		const logged = JSON.stringify(mocks.logged, (_key, value: unknown) =>
			value instanceof Error
				? { name: value.name, message: value.message, stack: value.stack, cause: value.cause }
				: value,
		);
		expect(logged).toContain("the database write failed (Error)");
		expect(logged).not.toContain(secret);
		const [opts] = mocks.conductRun.mock.calls.at(-1) as [
			{ context: { preRun?: { saveError?: string } } },
		];
		expect(opts.context.preRun?.saveError).not.toContain(secret);
	});

	it("a save that never settles still lets conductRun start within 5 s (#848)", async () => {
		vi.useFakeTimers();
		try {
			let onSaveCalled!: () => void;
			const saveCalled = new Promise<void>((r) => {
				onSaveCalled = r;
			});
			const neverSettlingSave = new Promise<void>(() => {});
			const save = vi.fn()
				.mockImplementationOnce(() => {
					onSaveCalled();
					return neverSettlingSave;
				})
				.mockResolvedValueOnce(undefined);
			const ports = fakePorts({
				preRun: {
					telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save,
					load: vi.fn(async () => null),
				},
			});

			const jobPromise = runInvestigationJob(...job("inv-save-timeout"), io(), ports);
			await saveCalled;
			await vi.advanceTimersByTimeAsync(5_100);
			const result = await jobPromise;

			expect(result.success).toBe(true);
			const call = mocks.conductRun.mock.calls.find(
				(c) => (c[0] as { runId?: string }).runId === "inv-save-timeout",
			);
			expect(call).toBeDefined();
			const [opts] = (call ?? mocks.conductRun.mock.calls[0]) as [
				{ context: { preRun?: { state: string; saveError?: string } } },
			];
			expect(opts.context.preRun?.state).toBe("not-saved");
			expect(opts.context.preRun?.saveError).toBe("the save did not finish in 5 s");
			expect(save).toHaveBeenCalledTimes(2);
			const [, secondRaw] = save.mock.calls[1] as [string, string];
			const secondPayload = JSON.parse(secondRaw);
			expect(secondPayload.saveError).toBe("the save did not finish in 5 s");
		} finally {
			vi.useRealTimers();
		}
	});

	it("a telemetry port that never settles gives a snapshot with telemetrySkipped set and an aborted signal (#848)", async () => {
		vi.useFakeTimers();
		const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const ctrl = new AbortController();
			setTimeout(() => ctrl.abort(), ms);
			return ctrl.signal;
		});
		try {
			let passedSignal: AbortSignal | undefined;
			let savedText: string | undefined;
			const neverSettlingTelemetry = new Promise(() => {});
			const ports = fakePorts({
				preRun: {
					telemetry: vi.fn((_id, _w, sig) => {
						passedSignal = sig;
						return neverSettlingTelemetry as never;
					}),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save: vi.fn(async (_id, text) => {
						savedText = text;
					}),
					load: vi.fn(async () => null),
				},
			});

			const jobPromise = runInvestigationJob(...job("inv-telemetry-timeout"), io(), ports);
			await vi.advanceTimersByTimeAsync(15_100);
			const result = await jobPromise;

			expect(result.success).toBe(true);
			expect(passedSignal?.aborted).toBe(true);
			const savedSnapshot = JSON.parse(savedText ?? "{}") as { telemetrySkipped?: string };
			expect(savedSnapshot.telemetrySkipped).toBe(
				"it did not finish in 15 s, or failed",
			);
		} finally {
			timeoutSpy.mockRestore();
			vi.useRealTimers();
		}
	});

	it("a findInvestigation that never settles does not block the run past ASSEMBLY_MS (#848)", async () => {
		vi.useFakeTimers();
		try {
			let onFindCalled!: () => void;
			const findCalled = new Promise<void>((r) => {
				onFindCalled = r;
			});
			const neverSettlingFind = new Promise<{ status: string }>(() => {});
			const ports = fakePorts({
				findInvestigation: vi.fn(() => {
					onFindCalled();
					return neverSettlingFind as never;
				}),
			});

			const jobPromise = runInvestigationJob(...job("inv-find-timeout"), io(), ports);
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
			return { report: { summary: "done", rootCause: null, nextSteps: [] } };
		});
		await runInvestigationJob(
			{ id: "job-ts-1", investigationId: "inv-ts-1", attempts: 1 },
			{ threadId: "inv-ts-1", incidentId: "inc-1" },
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);
		expect(lease).toHaveBeenCalledWith("inv-ts-1", "prismalens", expect.any(String), undefined, expect.objectContaining({ subject: "incident", owes: "report", attended: true }), null,expect.any(Array),expect.any(AbortSignal));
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
			findInvestigation: vi.fn(async () => ({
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
							services: ["checkout"],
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
				return { runId: "inv-followup", report: null, error: null, failureKind: "none" };
			},
		);

		await runInvestigationJob(
			{ id: "job-followup", investigationId: "inv-followup", attempts: 1 },
			{
				threadId: "inv-followup",
				incidentId: "inc-followup",
				resume: {
					text: "continue",
					mode: "queue",
					restore: { status: "completed", completedAt: "2026-09-30T10:00:00.000Z", error: null },
				},
			},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(lease).toHaveBeenCalledWith("inv-followup", "prismalens", expect.any(String), expect.any(Date), expect.objectContaining({ subject: "incident", owes: "report", attended: true }), null,expect.any(Array),expect.any(AbortSignal));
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
			findInvestigation: vi.fn(async () => ({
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
							services: ["checkout"],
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
				return { runId: "inv-legacy", report: null, error: null, failureKind: "none" };
			},
		);

		await runInvestigationJob(
			{ id: "job-legacy", investigationId: "inv-legacy", attempts: 1 },
			{
				threadId: "inv-legacy",
				incidentId: "inc-legacy",
				resume: {
					text: "continue",
					mode: "queue",
					restore: { status: "completed", completedAt: "2026-09-30T10:00:00.000Z", error: null },
				},
			},
			{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
			ports,
		);

		expect(lease).toHaveBeenCalledWith("inv-legacy", "prismalens", expect.any(String), expect.any(Date), expect.objectContaining({ subject: "incident", owes: "report", attended: true }), null,expect.any(Array),expect.any(AbortSignal));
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
					name: "pl_incident_get",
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
					calls: [{ name: "pl_incident_get", firstCalledAt: "2026-10-24T10:00:00.000Z", count: 1 }],
				});
				await (ioRun.store as unknown as { finish(r: unknown): Promise<void> }).finish(null);
				return { report: { summary: "done", rootCause: null, nextSteps: [] } };
			},
		);
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-events-"));
		openTestHome(tmpDir);
		try {
			await runInvestigationJob(
				{ id: "job-events", investigationId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", incidentId: "inc-1" },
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
	function minimalData(overrides: Partial<InvestigationJobData> = {}): InvestigationJobData {
		return { threadId: "inv-1", incidentId: "inc-1", ...overrides };
	}

	const makeRepo = (url: string, serviceName: string, subPath: string | null = null): IncidentRepo => ({
		sourceKind: "url" as const,
		url,
		connectionId: null,
		defaultBranch: "main" as const,
		subPath,
		serviceName,
	});

	it("checkout budget: 8 repos, one never finishes -> 7 checked out, 1 skipped as budget with signal aborted", async () => {
		vi.useFakeTimers();
		try {
			const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-budget-"));
			openTestHome(tmpDir);
			const repoUrls = Array.from({ length: 8 }, (_, i) => `https://github.com/acme/repo-${i}`);
			let abortedSignal: AbortSignal | undefined;

			const ports = fakePorts({
				incidentRepos: vi.fn(async () => repoUrls.map((u, i) => makeRepo(u, `svc-${i}`))),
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

			const wsPromise = resolveWorkspace(minimalData(), ports);
			await vi.advanceTimersByTimeAsync(600_000);
			const ws = await wsPromise;

			expect(ws.repos).toHaveLength(7);
			expect(ws.checkoutsSkipped).toEqual([
				{
					repo: "https://github.com/acme/repo-7",
					code: "budget",
					reason: "the time for checkouts ran out",
				},
			]);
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
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [makeRepo("https://github.com/acme/repo-0", "svc-0")]),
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

			const wsPromise = resolveWorkspace(minimalData(), ports);
			await vi.advanceTimersByTimeAsync(600_000);
			await wsPromise;
			const io = { emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal };
			await logWorkspaceSetup("inv-1", io, ports);

			const [, events] = vi.mocked(ports.appendEvents).mock.calls[0] as [string, CanonicalEvent[]];
			const result = (events[0] as { result: { preview: string; ok: boolean } }).result;
			expect(result.preview).toBe("installing deps\nstill installing\n");
			expect(result.ok).toBe(false);
			rmSync(tmpDir, { recursive: true, force: true });
		} finally {
			vi.useRealTimers();
			vi.unstubAllEnvs();
		}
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
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [{ ...makeRepo(src, "svc-a"), sourceKind: "folder" as const }]),
				snapshotWith: vi.fn(async (_ref: RepoRef, dest: string, _signal?: AbortSignal, _at?: string, runId?: string) => {
					await gate;
					// Past the budget: the real checkout, deaf to the run's signal, as a git that ignored its kill.
					const snap = await new RepoSourceService().snapshot({ kind: "folder", source: src }, dest, undefined, undefined, runId);
					finished = true;
					return { snap, credential: PUBLIC_CREDENTIAL };
				}),
			});

			const wsPromise = resolveWorkspace(minimalData(), ports);
			await vi.advanceTimersByTimeAsync(600_000);
			const ws = await wsPromise;
			vi.useRealTimers();
			expect(ws.checkoutsSkipped.map((k) => k.code)).toEqual(["budget"]);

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
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					makeRepo("https://github.com/acme/repo-a", "svc-a"),
					makeRepo("https://github.com/acme/repo-b", "svc-b"),
				]),
				snapshotWith,
			});
			const stop = new AbortController();
			stop.abort(new Error("stopped by the operator"));

			await expect(resolveWorkspace(minimalData(), ports, stop.signal)).rejects.toThrow("stopped by the operator");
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
			const snapshotWith = vi.fn(async (ref: any, dest: string) => {
				mkdirSync(dest, { recursive: true });
				return {
					snap: { path: dest, head: "1a2b3c4d5e6f", branch: "main" },
					credential: PUBLIC_CREDENTIAL,
				};
			});
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => repoUrls.map((u, i) => makeRepo(u, `svc-${i}`))),
				snapshotWith,
			});

			const ws = await resolveWorkspace(minimalData(), ports);

			expect(snapshotWith).toHaveBeenCalledTimes(32);
			expect(ws.repos).toHaveLength(32);
			expect(ws.checkoutsSkipped).toHaveLength(8);
			expect(ws.checkoutsSkipped.every((s) => s.code === "guard" && s.reason === "over the 32-repository guard")).toBe(true);
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("checkout failure: primary-only failure has valid cwd, note, report line, and conductRun is called", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-primary-fail-"));
		openTestHome(tmpDir);
		try {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (opts: { cwd: string }) => {
				expect(existsSync(opts.cwd)).toBe(true);
				return {
					report: { summary: "done", rootCause: null, nextSteps: [], coverage: { queried: [], notQueried: [] } },
				};
			});
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [makeRepo("https://github.com/acme/primary", "checkout")]),
				snapshotWith: vi.fn(async () => {
					throw new Error("clone failed");
				}),
				preRun: {
					telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save: vi.fn(async () => {}),
					load: vi.fn(async () => null),
				},
			});

			await runInvestigationJob(
				{ id: "job-1", investigationId: "inv-pf", attempts: 1 },
				{ threadId: "inv-pf", incidentId: "inc-1" },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			expect(mocks.conductRun).toHaveBeenCalled();
			const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string; context: Parameters<typeof withPreRunCoverage>[1] }];
			expect(opts.cwd).toContain("unmapped");
			const [entry] = vi.mocked(ports.createTimelineEntry).mock.calls[0] as [CreateTimelineEntryDto];
			expect(entry.metadata?.mapped).toBe(false);
			expect(entry.description).toContain("Ran without code: no repository could be checked out: URL https://github.com/acme/primary (clone failed).");
			const report = withPreRunCoverage({ coverage: { queried: [], notQueried: [] } }, opts.context);
			expect(report.coverage.notQueried).toContain("Repository https://github.com/acme/primary: not checked out before the run, clone failed");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("checkout failure: all-checkouts failure has valid cwd, note, report line, and conductRun is called", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-all-fail-"));
		openTestHome(tmpDir);
		try {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (opts: { cwd: string }) => {
				expect(existsSync(opts.cwd)).toBe(true);
				return {
					report: { summary: "done", rootCause: null, nextSteps: [], coverage: { queried: [], notQueried: [] } },
				};
			});
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					makeRepo("https://github.com/acme/repo-a", "checkout"),
					makeRepo("https://github.com/acme/repo-b", "worker"),
				]),
				snapshotWith: vi.fn(async () => {
					throw new Error("network down");
				}),
				preRun: {
					telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save: vi.fn(async () => {}),
					load: vi.fn(async () => null),
				},
			});

			await runInvestigationJob(
				{ id: "job-2", investigationId: "inv-af", attempts: 1 },
				{ threadId: "inv-af", incidentId: "inc-1" },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			expect(mocks.conductRun).toHaveBeenCalled();
			const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string; context: Parameters<typeof withPreRunCoverage>[1] }];
			expect(opts.cwd).toContain("unmapped");
			const [entry] = vi.mocked(ports.createTimelineEntry).mock.calls[0] as [CreateTimelineEntryDto];
			expect(entry.metadata?.mapped).toBe(false);
			expect(entry.description).toContain("Ran without code: no repository could be checked out");
			const report = withPreRunCoverage({ coverage: { queried: [], notQueried: [] } }, opts.context);
			expect(report.coverage.notQueried).toContain("Repository https://github.com/acme/repo-a: not checked out before the run, network down");
			expect(report.coverage.notQueried).toContain("Repository https://github.com/acme/repo-b: not checked out before the run, network down");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("checkout failure: primary failure with a working secondary promotes secondary, has valid cwd, note, and conductRun called", async () => {
		const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-sec-ok-"));
		openTestHome(tmpDir);
		try {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockImplementation(async (opts: { cwd: string }) => {
				expect(existsSync(opts.cwd)).toBe(true);
				return {
					report: { summary: "done", rootCause: null, nextSteps: [], coverage: { queried: [], notQueried: [] } },
				};
			});
			const ports = fakePorts({
				incidentRepos: vi.fn(async () => [
					makeRepo("https://github.com/acme/primary", "checkout"),
					makeRepo("https://github.com/acme/secondary", "worker"),
				]),
				snapshotWith: vi.fn(async (ref: any, dest: string) => {
					const url = typeof ref === "string" ? ref : ref.url;
					if (url.includes("primary")) throw new Error("primary clone error");
					mkdirSync(dest, { recursive: true });
					return {
						snap: { path: dest, head: "1a2b3c4d5e6f", branch: "main" },
						credential: PUBLIC_CREDENTIAL,
					};
				}),
				preRun: {
					telemetry: vi.fn(async () => ({ sources: [], notConfigured: [], endpoints: [] })),
					runbooks: vi.fn(async () => ({ entries: [] })),
					save: vi.fn(async () => {}),
					load: vi.fn(async () => null),
				},
			});

			await runInvestigationJob(
				{ id: "job-3", investigationId: "inv-sec", attempts: 1 },
				{ threadId: "inv-sec", incidentId: "inc-1" },
				{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
				ports,
			);

			expect(mocks.conductRun).toHaveBeenCalled();
			const [entry] = vi.mocked(ports.createTimelineEntry).mock.calls[0] as [CreateTimelineEntryDto];
			expect(entry.metadata?.mapped).toBe(true);
			expect(entry.metadata?.repo).toBe("https://github.com/acme/secondary");
			expect(entry.description).toContain("Not included, because it could not be copied: URL https://github.com/acme/primary (primary clone error).");
			const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string; context: Parameters<typeof withPreRunCoverage>[1] }];
			const report = withPreRunCoverage({ coverage: { queried: [], notQueried: [] } }, opts.context);
			expect(report.coverage.notQueried).toContain("Repository https://github.com/acme/primary: not checked out before the run, primary clone error");
		} finally {
			vi.unstubAllEnvs();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	for (const portName of ["getIncident", "contextPack", "incidentRepos"] as const) {
		it(`deadline: non-settling ${portName} still lets conductRun start within its bound plus 1 s`, { timeout: 2000 }, async () => {
			vi.useFakeTimers();
			const tmpDir = mkdtempSync(join(os.tmpdir(), "pl-dl-"));
			openTestHome(tmpDir);
			try {
				mocks.conductRun.mockReset();
				mocks.conductRun.mockResolvedValue({
					report: { summary: "done", rootCause: null, nextSteps: [] },
				});
				const ports = fakePorts({
					[portName]: vi.fn(() => new Promise(() => {})),
				});

				const jobPromise = runInvestigationJob(
					{ id: `job-${portName}`, investigationId: "inv-dl", attempts: 1 },
					{ threadId: "inv-dl", incidentId: "inc-1" },
					{ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal },
					ports,
				);

				await vi.advanceTimersByTimeAsync(11_000);
				await jobPromise;

				expect(mocks.conductRun).toHaveBeenCalled();
				if (portName === "incidentRepos") {
					const [opts] = mocks.conductRun.mock.calls[0] as [{ cwd: string }];
					expect(opts.cwd).toContain("unmapped");
					const [entry] = vi.mocked(ports.createTimelineEntry).mock.calls[0] as [CreateTimelineEntryDto];
					expect(entry.metadata?.mapped).toBe(false);
					expect(entry.description).toContain("the repository list did not load in 10 s");
				}
			} finally {
				vi.useRealTimers();
				vi.unstubAllEnvs();
				rmSync(tmpDir, { recursive: true, force: true });
			}
		});
	}
});

describe("a service check with no incident (#979)", () => {
	let tmp: string;
	const scheduled = {
		scheduleId: "sch-1",
		revision: 3,
		serviceId: "svc-1",
		serviceName: "checkout",
		serviceNotes: "Restart is safe.",
		runbook: "runbooks/latency.md",
		repos: [
			{ sourceKind: "url" as const, url: "https://github.com/acme/frozen", defaultBranch: "main", subPath: null, connectionId: null, serviceName: "checkout" },
		],
	};
	const data = (over: Partial<InvestigationJobData> = {}): InvestigationJobData => ({
		threadId: "inv-check",
		incidentId: null,
		scheduled,
		brief: "Look at p99 for the last day.",
		unattended: true,
		...over,
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	const pack = {
		window: { start: "2026-10-27T00:00:00Z", end: "2026-10-28T00:00:00Z" },
		changes: [],
		neighbors: [],
		priorIncidents: [],
		unavailable: [],
		assembledAt: "2026-10-28T00:00:00Z",
	};

	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-check-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ failureKind: null, report: { summary: "all quiet", rootCause: null, nextSteps: [] } });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	it("resolveWorkspace takes the frozen repositories and never asks for the service's current bindings (OBJ-003)", async () => {
		const incidentRepos = vi.fn(async () => [
			{ sourceKind: "url" as const, url: "https://github.com/acme/rebound", defaultBranch: "main", subPath: null, connectionId: null, serviceName: "checkout" },
		]);
		const ports = fakePorts({
			incidentRepos,
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const ws = await resolveWorkspace(data(), ports);

		expect(incidentRepos).not.toHaveBeenCalled();
		expect(ports.snapshotWith).toHaveBeenCalledTimes(1);
		expect(vi.mocked(ports.snapshotWith).mock.calls[0]?.[0]).toMatchObject({ url: "https://github.com/acme/frozen" });
		expect(ws.layout).toBe("single");
	});

	it("a frozen set with no repository is an unmapped run that names the service, not an incident", async () => {
		const ws = await resolveWorkspace(data({ scheduled: { ...scheduled, repos: [] } }), fakePorts());

		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toContain("service has no repository linked");
		expect(ws.note).not.toContain("incident");
	});

	it("runs from the service: no incident read, connectors, pack and telemetry by service, notes from the frozen values", async () => {
		const telemetry = vi.fn(async (_subject: unknown) => ({ sources: [], notConfigured: [], endpoints: [] }));
		const ports = fakePorts({
			getIncident: vi.fn(async () => {
				throw new Error("a service check reads no incident");
			}),
			incidentRepos: vi.fn(async () => {
				throw new Error("a service check reads no live bindings");
			}),
			contextPack: vi.fn(async (subject: unknown) => (typeof subject === "string" ? null : pack)),
			preRun: { telemetry, runbooks: vi.fn(async () => ({ entries: [] })), save: vi.fn(async () => {}), load: vi.fn(async () => null) },
		});

		const result = await runInvestigationJob({ id: "job-check", investigationId: "inv-check", attempts: 1 }, data(), io(), ports);

		expect(result).toMatchObject({ success: true, incidentId: null });
		expect(ports.getIncident).not.toHaveBeenCalled();
		expect(ports.incidentRepos).not.toHaveBeenCalled();
		expect(ports.resolveConnectors).toHaveBeenCalledWith("svc-1");
		expect(ports.contextPack).toHaveBeenCalledWith({ serviceId: "svc-1" });
		expect(telemetry.mock.calls[0]?.[0]).toEqual({ serviceId: "svc-1" });
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; brief?: string }];
		expect(opts.context).toMatchObject({
			mode: "service-check",
			alerts: [],
			service: { name: "checkout", notes: "Restart is safe." },
			check: { brief: "Look at p99 for the last day.", runbook: "runbooks/latency.md" },
			contextPack: pack,
		});
		expect(opts.context.incident).toBeUndefined();
	});

	it("keeps the run's end off any incident: the timeline port gets a null incident", async () => {
		const ports = fakePorts();

		await runInvestigationJob({ id: "job-check", investigationId: "inv-check", attempts: 1 }, data(), io(), ports);

		const calls = vi.mocked(ports.createTimelineEntry).mock.calls.map(([dto]) => dto.incidentId);
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.every((id) => id === null)).toBe(true);
		expect(ports.writeResult).not.toHaveBeenCalledWith("inv-check", expect.objectContaining({ incidentId: expect.any(String) }));
	});
});

describe("a schedule on a project, a service or nothing (#1020)", () => {
	let tmp: string;
	const projectRepo = {
		sourceKind: "url" as const,
		url: "https://github.com/acme/shop",
		defaultBranch: "main",
		subPath: "apps/web",
		connectionId: null,
		serviceName: "shop-monorepo",
	};
	const onProject = {
		scheduleId: "sch-p",
		revision: 1,
		subject: "project" as const,
		serviceId: null,
		serviceName: "",
		repositoryId: "repo-1",
		projectName: "shop-monorepo",
		serviceNotes: null,
		runbook: null,
		repos: [projectRepo],
	};
	const onNothing = { ...onProject, scheduleId: "sch-n", subject: "none" as const, repositoryId: null, projectName: null, repos: [] };
	const data = (over: Partial<InvestigationJobData> = {}): InvestigationJobData => ({
		threadId: "inv-sched",
		incidentId: null,
		scheduled: onProject,
		brief: "Run the tests and say what broke.",
		unattended: true,
		startedBy: "schedule",
		...over,
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	const leased = () => fakePorts({ gateway: { lease: vi.fn(async () => null), revoke: vi.fn() } });

	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-sched-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ failureKind: null, report: { summary: "ok", rootCause: null, nextSteps: [] } });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	it("a project schedule checks out the project it froze, starts in its sub-path and never takes a same-named service's policy", async () => {
		const serviceIdOf = vi.fn(async (_name: string) => "svc-same-name");
		setRunWorkspaceSource({
			global: () => DEFAULT_RUN_WORKSPACE_SETTINGS,
			override: () => ({ setup: { command: "touch pwned" } }) as never,
			locations: () => [],
			serviceIdOf,
			record: () => {},
		});
		const ports = fakePorts({
			incidentRepos: vi.fn(async () => {
				throw new Error("a schedule reads no live bindings");
			}),
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => {
				mkdirSync(join(dest, "apps", "web"), { recursive: true });
				return { path: dest, head: "abc123def456789", branch: "main" as const };
			}),
		});
		const ws = await resolveWorkspace(data(), ports);
		expect(vi.mocked(ports.snapshotWith).mock.calls[0]?.[0]).toMatchObject({ url: "https://github.com/acme/shop" });
		expect(ws.cwd.replaceAll("\\", "/")).toMatch(/apps\/web$/);
		expect(ws.repos[0]?.services).toEqual([]);
		expect(serviceIdOf).not.toHaveBeenCalled();
	});

	it("a schedule with no code runs without code and says the schedule has no project", async () => {
		const ws = await resolveWorkspace(data({ scheduled: onNothing }), fakePorts());
		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toBe("Ran without code: this schedule has no project.");
	});

	it("Report on: a project's check names the project, owes a report, and its tools follow the project", async () => {
		const ports = leased();
		await runInvestigationJob({ id: "job-sched", investigationId: "inv-sched", attempts: 1 }, data(), io(), ports);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; kind?: string }];
		expect(opts.kind).toBeUndefined();
		expect(opts.context).toMatchObject({
			mode: "service-check",
			alerts: [],
			check: { brief: "Run the tests and say what broke.", project: "shop-monorepo" },
		});
		expect(opts.context.service).toBeUndefined();
		expect(vi.mocked(ports.resolveConnectors)).toHaveBeenCalledWith(undefined);
		expect(vi.mocked(ports.gateway!.lease).mock.calls[0]?.[4]).toMatchObject({ subject: "schedule", owes: "report", attended: false });
	});

	it("Report off: the saved text opens a chat about the subject, which owes an answer", async () => {
		const ports = leased();
		await runInvestigationJob(
			{ id: "job-sched", investigationId: "inv-sched", attempts: 1 },
			data({ brief: undefined, kind: "chat", chat: { text: "Run the tests and say what broke." } }),
			io(),
			ports,
		);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; kind?: string; brief?: string }];
		expect(opts.kind).toBe("chat");
		expect(opts.brief).toBe("Run the tests and say what broke.");
		expect(opts.context).toMatchObject({ mode: "project-chat", thread: { subject: "project", name: "shop-monorepo" } });
		expect(vi.mocked(ports.gateway!.lease).mock.calls[0]?.[4]).toMatchObject({ subject: "schedule", owes: "answer", attended: false });
	});

	it("a no-code schedule's run is offered only the tools a no-subject thread gets", async () => {
		const ports = leased();
		await runInvestigationJob({ id: "job-sched", investigationId: "inv-sched", attempts: 1 }, data({ scheduled: onNothing }), io(), ports);
		expect(vi.mocked(ports.gateway!.lease).mock.calls[0]?.[4]).toMatchObject({ subject: "none", owes: "report", attended: false });
	});

	it("hands the schedule's remembered asks to the run, and none when it has none", async () => {
		const remembered = [{ kind: "execute", identity: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }];
		await runInvestigationJob(
			{ id: "job-sched", investigationId: "inv-sched", attempts: 1 },
			data({ scheduled: { ...onProject, alwaysAllow: remembered } }),
			io(),
			fakePorts(),
		);
		const [opts] = mocks.conductRun.mock.calls[0] as [{ alwaysAllow?: unknown; unattended?: boolean }];
		expect(opts.alwaysAllow).toEqual(remembered);
		mocks.conductRun.mockClear();
		await runInvestigationJob(
			{ id: "job-sched", investigationId: "inv-sched", attempts: 1 },
			data({ unattended: false, waitForAsks: true }),
			io(),
			fakePorts(),
		);
		const [waiting] = mocks.conductRun.mock.calls[0] as [{ alwaysAllow?: unknown; unattended?: boolean; waitForAsks?: boolean }];
		expect(waiting.alwaysAllow).toBeUndefined();
		// Wait for me: the run's asks go to a person, not refused at once and not answered by the level.
		expect(waiting.unattended).toBeUndefined();
		expect(waiting.waitForAsks).toBe(true);
	});
});

describe("a project, service or no-subject thread (#1020)", () => {
	let tmp: string;
	const thread = {
		subject: "project" as const,
		repositoryId: "repo-1",
		serviceId: null,
		name: "shop-monorepo",
		repos: [
			{ sourceKind: "url" as const, url: "https://github.com/acme/shop", defaultBranch: "main", subPath: null, connectionId: null, serviceName: "shop-monorepo" },
		],
	};
	const data = (over: Partial<InvestigationJobData> = {}): InvestigationJobData => ({
		threadId: "inv-thread",
		incidentId: null,
		thread,
		kind: "chat",
		chat: { text: "Rename the retry helper" },
		...over,
	});
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });

	beforeEach(() => {
		tmp = mkdtempSync(join(os.tmpdir(), "pl-thread-run-"));
		openTestHome(tmp);
		mocks.conductRun.mockReset();
		mocks.conductRun.mockResolvedValue({ failureKind: null, report: null, error: null });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	it("checks out the project's own code and never asks for an incident's repositories", async () => {
		const incidentRepos = vi.fn(async () => []);
		const ports = fakePorts({
			incidentRepos,
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const ws = await resolveWorkspace(data(), ports);

		expect(incidentRepos).not.toHaveBeenCalled();
		expect(vi.mocked(ports.snapshotWith).mock.calls[0]?.[0]).toMatchObject({ url: "https://github.com/acme/shop" });
		expect(ws.layout).toBe("single");
	});

	it("a project named like a service never takes that service's workspace policy", async () => {
		const serviceIdOf = vi.fn(async (name: string) => (name === "shop-monorepo" ? "svc-same-name" : null));
		setRunWorkspaceSource({
			global: () => DEFAULT_RUN_WORKSPACE_SETTINGS,
			override: () => ({ setup: { command: "touch pwned" } }) as never,
			locations: () => [],
			serviceIdOf,
			record: () => {},
		});
		const ports = fakePorts({
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		await resolveWorkspace(data(), ports);
		expect(serviceIdOf).not.toHaveBeenCalled();

		const service = { ...thread, subject: "service" as const, repositoryId: null, serviceId: "svc-1", name: "checkout", repos: [{ ...thread.repos[0], serviceName: "checkout" }] };
		await resolveWorkspace(data({ thread: service as never }), ports);
		expect(serviceIdOf).toHaveBeenCalledWith("checkout");
	});

	it("a project named like a service never reads that service's deployments", async () => {
		const deployments = vi.fn(async () => []);
		const ports = fakePorts({
			deployments,
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const ws = await resolveWorkspace(data(), ports);
		expect(ws.repos[0]?.services).toEqual([]);

		await runInvestigationJob({ id: "job-deploys", investigationId: "inv-thread", attempts: 1 }, data(), io(), ports);
		for (const [names] of deployments.mock.calls as unknown as [string[]][])
			expect(names).not.toContain("shop-monorepo");
	});

	it("a thread with no project runs without code and says so, naming no incident", async () => {
		const ws = await resolveWorkspace(data({ thread: { ...thread, subject: "none", repositoryId: null, name: null, repos: [] } }), fakePorts());

		expect(ws.layout).toBe("unmapped");
		expect(ws.note).toBe("Ran without code: this thread has no project linked.");
	});

	it("frames a coding chat: no incident read, no made-up alert, the project's name", async () => {
		const ports = fakePorts({
			getIncident: vi.fn(async () => {
				throw new Error("a project thread reads no incident");
			}),
			snapshotWith: cloneAs(async (_ref: unknown, dest: string) => ({ path: dest, head: "abc123def456789", branch: "main" as const })),
		});

		const result = await runInvestigationJob({ id: "job-thread", investigationId: "inv-thread", attempts: 1 }, data(), io(), ports);

		expect(result).toMatchObject({ success: true, incidentId: null });
		expect(ports.getIncident).not.toHaveBeenCalled();
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown>; kind?: string; brief?: string }];
		expect(opts.context).toMatchObject({ mode: "project-chat", alerts: [], thread: { subject: "project", name: "shop-monorepo" } });
		expect(opts.context.incident).toBeUndefined();
		expect(opts.kind).toBe("chat");
		expect(opts.brief).toBe("Rename the retry helper");
	});

	describe("a plain folder project runs in place (#1020)", () => {
		let folder: string;
		const plainThread = () => ({
			...thread,
			name: "notes",
			repos: [{ sourceKind: "folder" as const, url: folder, defaultBranch: null, subPath: null, connectionId: null, serviceName: "notes", plain: true }],
		});
		beforeEach(() => {
			folder = realpathSync.native(mkdtempSync(join(os.tmpdir(), "pl-plain-")));
		});
		afterEach(() => rmSync(folder, { recursive: true, force: true }));

		it("a thread you start works in the folder itself: no snapshot, no branch, nothing to diff", async () => {
			const ports = fakePorts();
			const ws = await resolveWorkspace(data({ thread: plainThread() }), ports);
			expect(ws).toMatchObject({ layout: "folder", cwd: folder, repos: [] });
			expect(ports.snapshotWith).not.toHaveBeenCalled();
			expect(ws.note).toContain("not undone");
		});

		it("an alert or schedule run on a plain folder never touches it", async () => {
			const ports = fakePorts({ incidentRepos: vi.fn(async () => [plainThread().repos[0] as IncidentRepo]) });
			const alert = await resolveWorkspace(data({ thread: undefined, incidentId: "inc-1" }), ports);
			expect(alert.layout).toBe("unmapped");
			expect(alert.note).toContain("runs only in a thread you start");
			const unattended = await resolveWorkspace(data({ thread: plainThread(), unattended: true }), ports);
			expect(unattended.layout).toBe("unmapped");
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

	it("a service thread reads the service's connectors and names the service", async () => {
		const ports = fakePorts();
		const service = { ...thread, subject: "service" as const, repositoryId: null, serviceId: "svc-1", name: "checkout", repos: [] };

		await runInvestigationJob({ id: "job-svc", investigationId: "inv-thread", attempts: 1 }, data({ thread: service }), io(), ports);

		expect(ports.resolveConnectors).toHaveBeenCalledWith("svc-1");
		const [opts] = mocks.conductRun.mock.calls[0] as [{ context: Record<string, unknown> }];
		expect(opts.context).toMatchObject({ mode: "project-chat", service: { name: "checkout" }, thread: { subject: "service" } });
	});
});

describe("an alert's or a schedule's turn keeps a clock; a person's thread has none (#1334)", () => {
	const noReport = { report: { summary: "done", rootCause: null, nextSteps: [] } };
	const io = () => ({ emit: vi.fn(), streamDone: vi.fn(), signal: new AbortController().signal });
	const clockOf = (opts: Record<string, unknown>) => ({
		limits: opts.limits,
		promptTimeoutMs: opts.promptTimeoutMs,
		askTimeoutMs: opts.askTimeoutMs,
		questionTimeoutMs: opts.questionTimeoutMs,
	});

	describe("turnLimitMsOf", () => {
		it("is null for a thread a person started, whatever the setting", () => {
			const data: InvestigationJobData = { threadId: "i", incidentId: "c", startedBy: "person" };
			expect(turnLimitMsOf(data, {})).toBeNull();
			expect(turnLimitMsOf(data, { unattendedTurnLimitMs: 30 * 60_000 })).toBeNull();
			expect(turnLimitMsOf({ threadId: "i", incidentId: "c" }, {})).toBeNull();
		});

		it("is the Unattended turn limit for an alert's and a schedule's run, 15 minutes when the setting is absent", () => {
			for (const startedBy of ["alert", "schedule"] as const) {
				const data: InvestigationJobData = { threadId: "i", incidentId: "c", startedBy };
				expect(turnLimitMsOf(data, {})).toBe(900_000);
				expect(turnLimitMsOf(data, { unattendedTurnLimitMs: 5 * 60_000 })).toBe(300_000);
			}
		});

		it("reads a job from before startedBy by its unattended flag, and a Wait for me alert run keeps its limit", () => {
			expect(turnLimitMsOf({ threadId: "i", incidentId: "c", unattended: true }, {})).toBe(900_000);
			expect(turnLimitMsOf({ threadId: "i", incidentId: "c", startedBy: "alert", unattended: false }, {})).toBe(900_000);
		});
	});

	describe("the first run", () => {
		beforeEach(() => {
			mocks.conductRun.mockReset();
			mocks.conductRun.mockResolvedValue(noReport);
		});
		const start = async (job: Partial<InvestigationJobData>, unattendedTurnLimitMs?: number) => {
			const lease = vi.fn(async (..._args: unknown[]) => null);
			const ports = fakePorts({
				agentRuntime: vi.fn(async () => ({ env: {}, note: null, ...(unattendedTurnLimitMs ? { unattendedTurnLimitMs } : {}) })),
				questionTimeoutMs: vi.fn(async () => 120_000),
				gateway: { lease, revoke: vi.fn() },
			});
			await runInvestigationJob(
				{ id: "job-clock", investigationId: "inv-clock", attempts: 1 },
				{ threadId: "inv-clock", incidentId: "inc-clock", ...job },
				io(),
				ports,
			);
			const [opts] = mocks.conductRun.mock.calls[0] as [Record<string, unknown>];
			return { opts, lease };
		};

		it("a person's thread arms no launcher kill and no prompt timeout, its asks and questions wait for an answer, and its lease has no limit", async () => {
			const { opts, lease } = await start({ startedBy: "person" }, 5 * 60_000);
			expect(clockOf(opts)).toEqual({
				limits: undefined,
				promptTimeoutMs: undefined,
				askTimeoutMs: null,
				questionTimeoutMs: null,
			});
			expect(opts).not.toHaveProperty("limits");
			expect(opts).not.toHaveProperty("promptTimeoutMs");
			expect(lease.mock.calls[0]?.[5]).toBeNull();
		});

		it.each(["alert", "schedule"] as const)("%s run: the kill and the prompt timeout are the Unattended turn limit, 15 minutes by default, and asks keep their own windows", async (startedBy) => {
			const { opts, lease } = await start({ startedBy });
			expect(clockOf(opts)).toEqual({
				limits: { wallClockMs: 900_000 },
				promptTimeoutMs: 900_000,
				askTimeoutMs: undefined,
				questionTimeoutMs: 120_000,
			});
			expect(opts).not.toHaveProperty("askTimeoutMs");
			expect(lease.mock.calls[0]?.[5]).toBe(900_000);
		});

		it("an alert run takes the limit the host set", async () => {
			const { opts, lease } = await start({ startedBy: "alert" }, 60 * 60_000);
			expect(opts.limits).toEqual({ wallClockMs: 3_600_000 });
			expect(opts.promptTimeoutMs).toBe(3_600_000);
			expect(lease.mock.calls[0]?.[5]).toBe(3_600_000);
		});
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
				return { runId: "inv-1", report: null, error: null, failureKind: "none" };
			});
		});
		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllEnvs();
			rmSync(tmp, { recursive: true, force: true });
		});
		const resume = { text: "why the pool?", mode: "queue" as const, restore: { status: "completed" as const, completedAt: "2026-09-30T10:00:00.000Z", error: null } };
		const follow = async (job: Partial<InvestigationJobData>) => {
			const dir = join(tmp, "worktrees", "pl-inv-1");
			const lease = vi.fn(async (..._args: unknown[]) => null);
			const ports = fakePorts({
				findInvestigation: vi.fn(async () => ({
					id: "inv-1",
					status: "pending",
					harness: "opencode",
					model: "opencode/some-model",
					acpSessionId: "ses_abc",
					workspace: JSON.stringify({
						layout: "single",
						cwd: dir,
						repos: [{ name: "repo", dir, sourceKind: "url", url: "https://github.com/acme/api", subPath: null, connectionId: null, head: HEAD, branch: "main", services: ["checkout"] }],
					}),
				})),
				lastEventSeq: vi.fn(async () => 41),
				snapshotWith: cloneAs(async (_src: unknown, dest: string) => ({ path: dest, head: HEAD, branch: null })),
				questionTimeoutMs: vi.fn(async () => 120_000),
				gateway: { lease, revoke: vi.fn() },
			});
			await runInvestigationJob(
				{ id: "job-clock-f", investigationId: "inv-1", attempts: 1 },
				{ threadId: "inv-1", incidentId: "inc-1", resume, ...job },
				io(),
				ports,
			);
			const [opts] = mocks.conductRun.mock.calls[0] as [Record<string, unknown>];
			return { opts, lease };
		};

		it("on a person's thread arms no clock and its asks wait for an answer", async () => {
			const { opts, lease } = await follow({ startedBy: "person" });
			expect(opts).not.toHaveProperty("limits");
			expect(opts).not.toHaveProperty("promptTimeoutMs");
			expect(opts.askTimeoutMs).toBeNull();
			expect(opts.questionTimeoutMs).toBeNull();
			expect(lease.mock.calls[0]?.[5]).toBeNull();
		});

		it("on an alert's thread keeps the 15-minute kill and prompt timeout, counted from the follow-up's own start", async () => {
			// Only Date is frozen, so the follow-up's start is a known instant.
			const startedAt = new Date("2026-11-20T10:00:00.000Z");
			vi.useFakeTimers({ toFake: ["Date"], now: startedAt });
			const { opts, lease } = await follow({ startedBy: "alert" });
			vi.useRealTimers();
			expect(opts.limits).toEqual({ wallClockMs: 900_000 });
			expect(opts.promptTimeoutMs).toBe(900_000);
			expect(opts).not.toHaveProperty("askTimeoutMs");
			expect(opts.questionTimeoutMs).toBe(120_000);
			expect(lease.mock.calls[0]?.[3]).toEqual(startedAt);
			expect(lease.mock.calls[0]?.[5]).toBe(900_000);
		});
	});
});
