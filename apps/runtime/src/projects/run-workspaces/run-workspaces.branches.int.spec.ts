// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Removing a kept worktree keeps its branch on the thread: real git, a real database. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { RunWorkspacesService } from "./run-workspaces.service.js";
import { startService, stopService } from "../../../test/support/running.js";

vi.setConfig({ testTimeout: 30_000 });

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" }).trim();

let prisma: PrismaService;
let service: RunWorkspacesService;
let root = "";
beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
});
afterAll(async () => {
	await prisma?.$disconnect();
});
beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "pl-removed-branch-"));
	service = new RunWorkspacesService(prisma);
	await startService(service);
});
afterEach(async () => {
	await stopService(service);
	setRunWorkspaceSource(null);
	rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** A finished thread's kept worktree, switched by `args`, then removed. */
async function removeAfter(...args: string[]) {
	const repo = join(root, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	git(repo, "commit", "-q", "--allow-empty", "-m", "a");
	const head = git(repo, "rev-parse", "HEAD");
	const { id } = await prisma.thread.create({ data: { status: "completed" } });
	const dir = runWorktreeDir(id);
	await bindRun(id, {});
	await addRunWorktree(repo, dir, head, id);
	await releaseWorktreesIn(dir);
	unbindRun(id);
	const recorded = { name: "repo", dir, sourceKind: "folder", url: repo, subPath: null, connectionId: null, head, branch: "main" };
	await prisma.thread.update({
		where: { id },
		data: { workspace: JSON.stringify({ layout: "single", cwd: dir, repos: [recorded] }) },
	});
	git(dir, ...args);
	expect(existsSync(dir)).toBe(true);

	expect((await removeKeptWorkspace(dir)).removed).toBe(true);
	await removalsStored();

	const row = await prisma.thread.findUniqueOrThrow({ where: { id } });
	return { recorded, repos: JSON.parse(row.workspace as string).repos, dir };
}

describe("RunWorkspacesService removal of a kept worktree", () => {
	it("stores the branch the agent switched to, and the commit, and leaves branch", async () => {
		const { recorded, repos } = await removeAfter("switch", "-q", "-c", "pl/walk5-notes");
		expect(repos).toEqual([
			{ ...recorded, lastBranch: "pl/walk5-notes", recovered: { head: recorded.head, branch: "pl/walk5-notes" } },
		]);
	});

	it("stores the commit and no last branch for a detached worktree, and leaves branch", async () => {
		const { recorded, repos } = await removeAfter("switch", "-q", "--detach");
		expect(repos).toEqual([{ ...recorded, lastBranch: null, recovered: { head: recorded.head, branch: null } }]);
	});

	it("names the branch in the stored removal record", async () => {
		const { dir } = await removeAfter("switch", "-q", "-c", "pl/walk5-notes");
		const removed = (await service.removals()).filter((r) => r.removed && r.dir === dir);
		expect(removed).toEqual([expect.objectContaining({ branch: "pl/walk5-notes" })]);
	});
});
