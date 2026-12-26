// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The thread list's branch: real git on mkdtemp folders, so it is read from the checkout. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadFeedQuerySchema } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadsService } from "./threads.service.js";

vi.setConfig({ testTimeout: 20_000 });

const NOW = new Date("2026-11-10T12:00:00Z");
const RUN = "00000000-0000-4000-8000-000000000001";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commit = (cwd: string, file: string, text = file) => {
	writeFileSync(join(cwd, file), text);
	git(cwd, "add", file);
	git(cwd, "commit", "-q", "-m", text);
};

let root = "";
let repo = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-feed-branch-"));
	repo = join(root, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	commit(repo, "a");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const row = (dir: string, over: Record<string, unknown> = {}) => ({
	id: RUN,
	scheduleId: null,
	repositoryId: null,
	status: "completed",
	kind: "chat",
	title: "A thread",
	accessLevel: null,
	harness: null,
	model: null,
	effort: null,
	startedAt: null,
	completedAt: null,
	rootCause: null,
	error: null,
	awaitingApprovalAt: null,
	lastTurnOutcome: "answered",
	lastVisitedAt: new Date("2026-11-10T11:59:00Z"),
	settledAt: null,
	origin: "local",
	schemaVersion: 1,
	createdAt: new Date("2026-11-10T11:00:00Z"),
	updatedAt: new Date("2026-11-10T11:00:00Z"),
	repository: null,
	service: null,
	workspace: JSON.stringify({
		layout: "single",
		cwd: dir,
		repos: [
			{
				name: "repo",
				dir,
				sourceKind: "folder",
				url: repo,
				subPath: null,
				connectionId: null,
				head: "abc",
				branch: "main",
			},
		],
	}),
	...over,
});

/** The one listed thread's section and branch. */
async function listed(thread: ReturnType<typeof row>, query: { archived?: boolean } = {}) {
	const prisma = {
		threadWake: {
			updateMany: async () => ({ count: 0 }),
			findMany: async () => [],
		},
		investigation: {
			findMany: async (args?: { where?: { id?: unknown } }) =>
				args?.where?.id ? [] : [thread],
			findUnique: async () => null,
		},
		queueItem: { groupBy: vi.fn(async () => []) },
		investigationEvent: {
			groupBy: async () => [],
			findFirst: async () => null,
			findMany: async () => [],
		},
		setting: { findUnique: async () => null },
	};
	const service = new ThreadsService(
		prisma as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{ consume: async () => "none", withDrafts: async () => new Set() } as never,
		{ compose: async () => undefined } as never,
		{ rowGlyphs: async () => new Map() } as never,
		{} as never,
	);
	const feed = await service.feed(ThreadFeedQuerySchema.parse(query), NOW);
	const t = feed.units[0]?.threads[0];
	return { section: t?.section, branch: t?.branch };
}
const branchFor = async (dir: string) => (await listed(row(dir))).branch;

describe("ThreadsService feed branch", () => {
	it("shows the branch the folder switched to, not the stored one", async () => {
		git(repo, "switch", "-q", "-c", "pl/walk5-notes");
		expect(await branchFor(repo)).toBe("pl/walk5-notes");
	});

	it("shows the branch a linked worktree switched to from its detached start", async () => {
		const tree = join(root, "tree");
		git(repo, "worktree", "add", "-q", "--detach", tree);
		git(tree, "switch", "-q", "-c", "pl/walk5-notes");
		expect(await branchFor(tree)).toBe("pl/walk5-notes");
	});

	it("shows the stored branch when the folder is gone", async () => {
		const gone = join(root, "gone");
		expect(existsSync(gone)).toBe(false);
		expect(await branchFor(gone)).toBe("main");
	});

	it("shows the stored branch when the folder is not a git checkout", async () => {
		const plain = join(root, "plain");
		mkdirSync(plain);
		expect(await branchFor(plain)).toBe("main");
	});

	it("shows null for a detached checkout, though a branch is stored", async () => {
		git(repo, "switch", "-q", "--detach");
		expect(await branchFor(repo)).toBeNull();
	});

	it("shows null for a detached linked worktree, though a branch is stored", async () => {
		const tree = join(root, "tree");
		git(repo, "worktree", "add", "-q", "--detach", tree);
		expect(await branchFor(tree)).toBeNull();
	});

	it("shows the branch being rebased while a rebase is stopped on a conflict", async () => {
		const tree = join(root, "tree");
		git(repo, "worktree", "add", "-q", "-b", "pl/walk5-notes", tree);
		commit(tree, "c", "theirs");
		commit(repo, "c", "ours");
		expect(() => git(tree, "rebase", "main")).toThrow();
		expect(git(tree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
		expect(git(tree, "status", "--porcelain")).toBe("AA c");
		expect(await branchFor(tree)).toBe("pl/walk5-notes");
	});

	it("shows a multi workspace the second repo's live branch when the first is detached", async () => {
		const second = join(root, "second");
		execFileSync("git", ["clone", "-q", repo, second]);
		git(second, "switch", "-q", "-c", "pl/walk5-notes");
		git(repo, "switch", "-q", "--detach");
		const workspace = JSON.stringify({
			layout: "multi",
			cwd: root,
			repos: [repo, second].map((dir, i) => ({
				name: `repo${i}`,
				dir,
				sourceKind: "folder",
				url: repo,
				subPath: null,
				connectionId: null,
				head: "abc",
				branch: "main",
			})),
		});
		expect((await listed(row(repo, { workspace }))).branch).toBe("pl/walk5-notes");
	});

	/** A row stored as on `main`, with `over` on its one repo. */
	const kept = (
		dir: string,
		over: Record<string, unknown>,
		rowOver: Record<string, unknown> = {},
		layout = "single",
	) =>
		row(dir, {
			workspace: JSON.stringify({
				layout,
				cwd: dir,
				repos: [{ name: "repo", dir, sourceKind: "folder", url: repo, subPath: null, connectionId: null, head: "abc", branch: "main", ...over }],
			}),
			...rowOver,
		});
	const old = new Date("2026-11-01T00:00:00Z");
	const settled = { createdAt: old, updatedAt: old };
	const switchAway = () => git(repo, "switch", "-q", "-c", "pl/moved-on");

	it("shows an active thread its folder's branch over lastBranch", async () => {
		switchAway();
		expect((await listed(kept(repo, { lastBranch: "pl/walk5-notes" }))).branch).toBe("pl/moved-on");
	});

	it("shows an active thread lastBranch when the folder is gone", async () => {
		const gone = join(root, "gone");
		expect((await listed(kept(gone, { lastBranch: "pl/walk5-notes" }))).branch).toBe("pl/walk5-notes");
	});

	it("shows an active thread lastBranch when the folder is not a git checkout", async () => {
		const plain = join(root, "plain");
		mkdirSync(plain);
		expect((await listed(kept(plain, { lastBranch: "pl/walk5-notes" }))).branch).toBe("pl/walk5-notes");
	});

	it("shows an active thread no branch when the folder is gone and lastBranch is null", async () => {
		expect((await listed(kept(join(root, "gone"), { lastBranch: null }))).branch).toBeNull();
	});

	it("shows a settled in_place thread lastBranch after its checkout moved to another branch", async () => {
		switchAway();
		expect(await listed(kept(repo, { lastBranch: "pl/walk5-notes" }, settled, "in_place"))).toEqual({
			section: "settled",
			branch: "pl/walk5-notes",
		});
	});

	it("shows an archived in_place thread lastBranch after its checkout moved to another branch", async () => {
		switchAway();
		const thread = kept(repo, { lastBranch: "pl/walk5-notes" }, { archivedAt: old }, "in_place");
		expect((await listed(thread, { archived: true })).branch).toBe("pl/walk5-notes");
	});

	it("shows a settled thread lastBranch though its own folder is on another branch", async () => {
		const tree = join(root, "tree");
		git(repo, "worktree", "add", "-q", "-b", "pl/moved-on", tree);
		expect(await listed(kept(tree, { lastBranch: "pl/walk5-notes" }, settled))).toEqual({
			section: "settled",
			branch: "pl/walk5-notes",
		});
	});

	it("shows a settled thread no branch when lastBranch is null, though one is recorded", async () => {
		switchAway();
		expect(await listed(kept(repo, { lastBranch: null }, settled))).toEqual({
			section: "settled",
			branch: null,
		});
	});

	it("shows a settled thread without lastBranch its recorded branch, not the folder's", async () => {
		switchAway();
		expect(await listed(kept(repo, {}, settled))).toEqual({
			section: "settled",
			branch: "main",
		});
	});

	it("shows an archived thread without lastBranch its recorded branch, not the folder's", async () => {
		switchAway();
		const thread = kept(repo, {}, { archivedAt: old });
		expect((await listed(thread, { archived: true })).branch).toBe("main");
	});
});
