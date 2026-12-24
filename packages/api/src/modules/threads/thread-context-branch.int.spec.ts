// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The details box's branch: real git on mkdtemp folders, so it is read from the checkout. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadContextSchema } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadContextService } from "./thread-context.service.js";

vi.setConfig({ testTimeout: 20_000 });

const RUN = "11111111-1111-4111-8111-111111111111";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let root = "";
let repo = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-context-branch-"));
	repo = join(root, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	writeFileSync(join(repo, "a"), "a");
	git(repo, "add", "a");
	git(repo, "commit", "-q", "-m", "a");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function branches(layout: "in_place" | "single", dir: string) {
	const head = git(repo, "rev-parse", "HEAD");
	const row = {
		id: RUN,
		title: "A thread",
		status: "completed",
		kind: "chat",
		harness: "claude-code",
		model: "opus",
		effort: null,
		agentPlan: null,
		workspace: JSON.stringify({
			layout,
			cwd: dir,
			repos: [{ name: "repo", dir, sourceKind: "folder", url: repo, subPath: null, connectionId: null, head, branch: "main", services: [] }],
			...(layout === "in_place"
				? { borrowed: { path: dir, head, branch: "main", dirty: { staged: 0, unstaged: 0, untracked: 0 } } }
				: {}),
		}),
		incidentId: null,
		scheduleId: null,
		repositoryId: null,
		serviceId: null,
		helperPlace: null,
		repository: null,
		service: null,
	};
	const prisma = {
		investigation: {
			findUnique: async () => row,
			findMany: async () => [],
		},
		investigationEvent: {
			findFirst: async () => null,
			findMany: async () => [],
		},
	};
	const prs = { stored: async () => [], ownPrIds: async () => [] };
	const workspaces = { listForRun: async () => [] };
	const svc = new ThreadContextService(prisma as never, prs as never, workspaces as never);
	const ctx = ThreadContextSchema.parse(await svc.context(RUN, true));
	return ctx.workspace?.repos.map((r) => r.branch);
}

describe.each(["in_place", "single"] as const)("ThreadContextService branch, %s layout", (layout) => {
	it("shows the branch the folder switched to, not the stored one", async () => {
		git(repo, "switch", "-q", "-c", "pl/walk5-notes");
		expect(await branches(layout, repo)).toEqual(["pl/walk5-notes"]);
	});

	it("shows the stored branch when the folder is gone", async () => {
		const gone = join(root, "gone");
		expect(existsSync(gone)).toBe(false);
		expect(await branches(layout, gone)).toEqual(["main"]);
	});

	it("shows null for a detached checkout, though a branch is stored", async () => {
		git(repo, "switch", "-q", "--detach");
		expect(await branches(layout, repo)).toEqual([null]);
	});

	it("shows null while a rebase is stopped on a conflict", async () => {
		const change = (text: string) => {
			writeFileSync(join(repo, "c"), text);
			git(repo, "add", "c");
			git(repo, "commit", "-q", "-m", text);
		};
		git(repo, "switch", "-q", "-c", "pl/walk5-notes");
		change("theirs");
		git(repo, "switch", "-q", "main");
		change("ours");
		git(repo, "switch", "-q", "pl/walk5-notes");
		expect(() => git(repo, "rebase", "main")).toThrow();
		expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
		expect(git(repo, "status", "--porcelain")).toBe("AA c");
		expect(await branches(layout, repo)).toEqual([null]);
	});
});
