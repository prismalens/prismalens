// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The service's sweep over the real workspace sweep, on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	addRunWorktree,
	bindRun,
	releaseWorktreesIn,
	removalsStored,
	removeKeptWorkspace,
	runWorktreeDir,
	setRunWorkspaceSource,
	unbindRun,
} from "../../agents/harness/run-worktree.js";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { RunWorkspacesService } from "./run-workspaces.service.js";
import { startService, stopService } from "../../../test/support/running.js";

vi.setConfig({ testTimeout: 30_000 }); // real git; 3x the slowest expected case, at least 5 s (#1154)

let tmp: string;
let restoreHome: () => void;

const git = (args: string[], cwd: string) =>
	execFileSync("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })
		.toString()
		.trim();

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-sweep-"));
	restoreHome = openTestHome(join(tmp, "app")).restore;
});

afterEach(() => {
	vi.restoreAllMocks();
	setRunWorkspaceSource(null);
	restoreHome();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe("RunWorkspacesService.sweep", () => {
	it("keeps a finished run's workspace and a running one's, and warns of nothing (#1487)", async () => {
		const prisma = {
			withRemoved: { repository: { findMany: async () => [] } },
			setting: {
				findMany: async () => [],
				findUnique: async () => null,
				upsert: async () => ({}),
				deleteMany: async () => ({ count: 0 }),
			},
			service: { findUnique: async () => null },
			repository: { findMany: async () => [] },
			threadRoot: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
			thread: {
				updateMany: async () => ({ count: 0 }),
				findMany: async ({ where }: { where: { status?: unknown } }) => {
					if (where.status) return [{ id: "live" }];
					return [];
				},
				findUnique: async ({ where }: { where: { id: string } }) => ({
					id: where.id,
					status: where.id === "live" ? "running" : "completed",
					endReason: null,
				}),
			},
		};
		const service = new RunWorkspacesService(prisma as unknown as PrismaService);
		await startService(service);
		try {
			const repo = join(tmp, "repo");
			git(["init", "-q", "-b", "main", repo], tmp);
			writeFileSync(join(repo, "a.txt"), "v1");
			git(["add", "a.txt"], repo);
			git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "init"], repo);
			const head = git(["rev-parse", "HEAD"], repo);
			for (const id of ["done", "live"]) {
				await bindRun(id, { projectId: "svc" });
				await addRunWorktree(repo, runWorktreeDir(id), head, id);
				await releaseWorktreesIn(runWorktreeDir(id));
				unbindRun(id);
			}
			const done = runWorktreeDir("done");
			const live = runWorktreeDir("live");
			expect([existsSync(done), existsSync(live)]).toEqual([true, true]);
			const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

			await service.sweep();

			expect(warn.mock.calls).toEqual([]);
			expect([existsSync(done), existsSync(live)]).toEqual([true, true]);
		} finally {
			await stopService(service);
		}
	});

	it("a service's saved keep-days override keeps its resolved run's workspace at the override's location under a global always-remove (#1673)", async () => {
		const location = join(tmp, "svc-runs");
		const prisma = {
			withRemoved: { repository: { findMany: async () => [] } },
			setting: {
				findMany: async () => [
					{ key: "runWorkspace.global", value: JSON.stringify({ retention: { kind: "always-remove" } }) },
					{
						key: "runWorkspace.service.svc",
						value: JSON.stringify({ retention: { kind: "keep-days", days: 30 }, location }),
					},
				],
				findUnique: async () => null,
				upsert: async () => ({}),
				deleteMany: async () => ({ count: 0 }),
			},
			service: { findUnique: async () => null },
			repository: { findMany: async () => [] },
			threadRoot: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
			thread: {
				updateMany: async () => ({ count: 0 }),
				// Stored, and neither live nor interrupted: only the saved override can keep it.
				findMany: async ({ where }: { where: { id?: unknown } }) => (where.id ? [{ id: "kept" }] : []),
				findUnique: async ({ where }: { where: { id: string } }) => ({
					id: where.id,
					status: "completed",
					endReason: null,
				}),
			},
		};
		const service = new RunWorkspacesService(prisma as unknown as PrismaService);
		await startService(service);
		try {
			const repo = join(tmp, "repo");
			git(["init", "-q", "-b", "main", repo], tmp);
			writeFileSync(join(repo, "a.txt"), "v1");
			git(["add", "a.txt"], repo);
			git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "init"], repo);
			await bindRun("kept", { projectId: "svc" });
			const dir = runWorktreeDir("kept");
			await addRunWorktree(repo, dir, git(["rev-parse", "HEAD"], repo), "kept");
			unbindRun("kept");

			await service.sweep();

			expect([dir, existsSync(join(dir, "a.txt"))]).toEqual([join(location, "pl-kept"), true]);
		} finally {
			await stopService(service);
		}
	});
});

describe("RunWorkspacesService: a folder kept only for loose files", () => {
	it("is listed as holding changes whatever the rule says, and Remove deletes it", async () => {
		const global = { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "keep-days", days: 3 } };
		const prisma = {
			withRemoved: { repository: { findMany: async () => [] } },
			setting: {
				findMany: async () => [{ key: "runWorkspace.global", value: JSON.stringify(global) }],
				findUnique: async () => null,
				upsert: async () => ({}),
				deleteMany: async () => ({ count: 0 }),
			},
			repository: { findMany: async () => [] },
			threadRoot: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
			thread: {
				updateMany: async () => ({ count: 0 }),
				findMany: async ({ where }: { where: { status?: unknown } }) =>
					where.status ? [] : [{ id: "loose", title: "Notes" }],
				findUnique: async () => ({ id: "loose", status: "completed", endReason: null }),
			},
		};
		const service = new RunWorkspacesService(prisma as unknown as PrismaService);
		await startService(service);
		try {
			const dir = runWorktreeDir("loose");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "plan.md"), "mine");
			const keptAt = "2026-01-02T03:04:05.000Z";
			utimesSync(dir, new Date(keptAt), new Date(keptAt));
			const row = { dir, method: "worktree", keptAt, reason: "changed" };

			expect(await service.listForRun("loose")).toMatchObject([row]);
			expect((await service.disk()).workspaces).toMatchObject([
				{ ...row, runId: "loose", title: "Notes", bytes: 4, live: false },
			]);

			expect(await service.remove("loose", dir)).toEqual({ removed: true, reason: "removed-by-user" });
			expect(existsSync(dir)).toBe(false);
			expect(await service.listForRun("loose")).toEqual([]);
		} finally {
			await stopService(service);
		}
	});
});

describe("RunWorkspacesService: the scratch folder of a thread with no repository", () => {
	it("can't be removed while its thread works in it, and can once the turn ends", async () => {
		let status = "running";
		const prisma = {
			withRemoved: { repository: { findMany: async () => [] } },
			setting: {
				findMany: async () => [],
				findUnique: async () => null,
				upsert: async () => ({}),
				deleteMany: async () => ({ count: 0 }),
			},
			repository: { findMany: async () => [] },
			threadRoot: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
			thread: {
				updateMany: async () => ({ count: 0 }),
				findMany: async ({ where }: { where: { status?: { in: string[] } } }) =>
					!where.status || where.status.in.includes(status) ? [{ id: "scratch", title: "Notes" }] : [],
				findUnique: async () => ({ id: "scratch", status, endReason: null }),
			},
		};
		const service = new RunWorkspacesService(prisma as unknown as PrismaService);
		await startService(service);
		try {
			const dir = join(tmp, "app", "state", "runs", "scratch", "unmapped");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "plan.md"), "mine");
			const live = async () => (await service.disk()).workspaces.map((w) => [w.dir, w.bytes, w.live]);

			expect(await live()).toEqual([[dir, 4, true]]);
			expect(await service.remove("scratch", dir)).toEqual({ removed: false, reason: "live" });
			expect(readFileSync(join(dir, "plan.md"), "utf8")).toBe("mine");

			status = "completed";
			expect(await live()).toEqual([[dir, 4, false]]);
			expect(await service.remove("scratch", dir)).toEqual({ removed: true, reason: "removed-by-user" });
			expect(existsSync(dir)).toBe(false);
		} finally {
			await stopService(service);
		}
	});
});

describe("RunWorkspacesService: a stop during a sweep", () => {
	it("removes nothing the sweep had not reached: neither a finished run's workspace nor one no run is stored for", async () => {
		let stopped: Promise<void> | undefined;
		const asked: string[] = [];
		const prisma = {
			withRemoved: { repository: { findMany: async () => [] } },
			setting: {
				findMany: async () => [
					{ key: "runWorkspace.global", value: JSON.stringify({ retention: { kind: "always-remove" } }) },
				],
				findUnique: async () => null,
				upsert: async () => ({}),
				deleteMany: async () => ({ count: 0 }),
			},
			service: { findUnique: async () => null },
			repository: { findMany: async () => [] },
			threadRoot: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
			thread: {
				updateMany: async () => ({ count: 0 }),
				findMany: async () => [],
				findUnique: async ({ where, select }: { where: { id: string }; select: object }) => {
					// The sweep asks which runs exist by id alone, `a-done` first, so `b-orphan` comes after the stop.
					if (Object.keys(select).join() === "id") {
						asked.push(where.id);
						stopped = stopService(service);
					}
					return where.id === "a-done" ? { id: where.id, status: "completed", endReason: null } : null;
				},
			},
		};
		const service = new RunWorkspacesService(prisma as unknown as PrismaService);
		await startService(service);
		const repo = join(tmp, "repo");
		git(["init", "-q", "-b", "main", repo], tmp);
		git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "init"], repo);
		const dirs: string[] = [];
		for (const id of ["a-done", "b-orphan"]) {
			await addRunWorktree(repo, runWorktreeDir(id), git(["rev-parse", "HEAD"], repo), id);
			unbindRun(id);
			dirs.push(runWorktreeDir(id));
		}

		expect(dirs.map((dir) => existsSync(dir))).toEqual([true, true]);

		await service.sweep();
		await stopped;

		expect(asked).toEqual(["a-done"]);
		expect(dirs.map((dir) => existsSync(dir))).toEqual([true, true]);
	});
});

describe("RunWorkspacesService.record", () => {
	it("a removal whose write failed is written by the next read, and that read fails while it cannot be", async () => {
		const thread = { id: "r1", keptWorktrees: "" };
		let failures = 2;
		const settings = new Map<string, string>();
		const prisma = {
			withRemoved: { repository: { findMany: async () => [] } },
			setting: {
				findMany: async () => [],
				findUnique: async ({ where }: { where: { key: string } }) =>
					settings.has(where.key) ? { value: settings.get(where.key) } : null,
				upsert: async ({ create }: { create: { key: string; value: string } }) => settings.set(create.key, create.value),
				deleteMany: async () => ({ count: 0 }),
			},
			service: { findUnique: async () => null },
			repository: { findMany: async () => [] },
			threadRoot: { findMany: async () => [] },
			checkoutLease: { findMany: async () => [] },
			thread: {
				findMany: async () => [],
				findUnique: async () => ({ ...thread, status: "completed", endReason: null }),
				updateMany: async ({ data }: { data: { keptWorktrees: string } }) => {
					if (failures-- > 0) throw new Error("database is locked");
					thread.keptWorktrees = data.keptWorktrees;
					return { count: 1 };
				},
			},
		};
		vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const service = new RunWorkspacesService(prisma as unknown as PrismaService);
		await startService(service);
		try {
			const repo = join(tmp, "repo");
			git(["init", "-q", "-b", "main", repo], tmp);
			git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "init"], repo);
			const dir = runWorktreeDir("r1");
			await bindRun("r1", { project: "svc" });
			await addRunWorktree(repo, dir, git(["rev-parse", "HEAD"], repo), "r1");
			await releaseWorktreesIn(dir);
			unbindRun("r1");
			await removalsStored();
			thread.keptWorktrees = JSON.stringify([dir, join(tmp, "other")]);

			expect((await removeKeptWorkspace(dir)).removed).toBe(true);
			await expect(removalsStored()).rejects.toThrow("database is locked");
			expect(JSON.parse(thread.keptWorktrees)).toEqual([dir, join(tmp, "other")]);

			await removalsStored();
			expect(JSON.parse(thread.keptWorktrees)).toEqual([join(tmp, "other")]);
			expect((await service.removals()).filter((r) => r.removed).map((r) => r.dir)).toEqual([dir]);
		} finally {
			await stopService(service);
		}
	});
});
