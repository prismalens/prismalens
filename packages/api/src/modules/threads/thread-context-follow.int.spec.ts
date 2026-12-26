// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A shown thread's branch follows its folder: real git, and the change stream pages listen to. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../core/live/live-changes.js";
import { ThreadContextService } from "./thread-context.service.js";

vi.setConfig({ testTimeout: 20_000 });

const RUN = "22222222-2222-4222-8222-222222222222";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let root = "";
let tree = "";
let svc: ThreadContextService;
let stop: AbortController;
let hints: (readonly string[] | undefined)[];

const shown = async () => {
	const repo = (await svc.context(RUN, true)).workspace?.repos[0];
	return { branch: repo?.branch, tip: repo?.tip };
};

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "pl-context-follow-"));
	const repo = join(root, "repo");
	tree = join(root, "tree");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	writeFileSync(join(repo, "a"), "a");
	git(repo, "add", "a");
	git(repo, "commit", "-q", "-m", "a");
	git(repo, "worktree", "add", "-q", "--detach", tree);
	const head = git(repo, "rev-parse", "HEAD");
	const row = {
		id: RUN,
		title: "A thread",
		status: "running",
		kind: "chat",
		harness: "claude-code",
		workspace: JSON.stringify({
			layout: "single",
			cwd: tree,
			repos: [
				{
					name: "repo",
					dir: tree,
					sourceKind: "folder",
					url: repo,
					subPath: null,
					connectionId: null,
					head,
					branch: "HEAD",
					services: [],
				},
			],
		}),
	};
	const prisma = {
		investigation: { findUnique: async () => row, findMany: async () => [] },
		investigationEvent: {
			findFirst: async () => null,
			findMany: async () => [],
		},
	};
	svc = new ThreadContextService(
		prisma as never,
		{ stored: async () => [], ownPrIds: async () => [] } as never,
		{ listForRun: async () => [] } as never,
	);
	stop = new AbortController();
	hints = [];
	void (async () => {
		for await (const c of liveChanges.subscribe(stop.signal))
			if ("topics" in c && c.topics.includes("threads")) hints.push(c.scope);
	})();
});
afterEach(() => {
	stop.abort();
	svc.onModuleDestroy();
	rmSync(root, { recursive: true, force: true });
});

describe("a thread whose details are shown", () => {
	it("hints its own thread once when a branch is made in its folder", async () => {
		expect((await shown()).branch).toBeNull();
		git(tree, "switch", "-q", "-c", "fix/made-in-the-turn");

		await vi.waitFor(() => expect(hints).toEqual([[RUN]]), { timeout: 10_000 });
		expect((await shown()).branch).toBe("fix/made-in-the-turn");
		await wait(2_000);
		expect(hints).toEqual([[RUN]]);
	});

	it("still hints the page when another reader sees the new branch first", async () => {
		expect((await shown()).branch).toBeNull();
		git(tree, "switch", "-q", "-c", "fix/read-elsewhere");
		expect((await shown()).branch).toBe("fix/read-elsewhere");

		await vi.waitFor(() => expect(hints).toEqual([[RUN]]), { timeout: 10_000 });
	});

	it("hints its own thread of a commit on the branch it is on", async () => {
		git(tree, "switch", "-q", "-c", "fix/same-branch");
		const before = await shown();
		writeFileSync(join(tree, "b"), "b");
		git(tree, "add", "b");
		git(tree, "commit", "-q", "-m", "b");

		await vi.waitFor(() => expect(hints).toEqual([[RUN]]), { timeout: 10_000 });
		const after = await shown();
		expect(after).toEqual({
			branch: before.branch,
			tip: git(tree, "rev-parse", "HEAD"),
		});
		expect(after.tip).not.toBe(before.tip);
	});
});
