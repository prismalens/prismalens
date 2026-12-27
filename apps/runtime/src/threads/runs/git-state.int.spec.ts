// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "../../host/config/held-files.js";
import { ThreadContextSchema } from "@prismalens/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadContextService } from "../thread-context.service.js";
import {
	forgetGitState,
	newsOf,
	readGitState,
	workspaceGitState,
} from "./git-state.js";
import { setRemoteHead } from "./remote-heads.js";

vi.setConfig({ testTimeout: 30_000 });

const ident = ["-c", "user.email=test@test.local", "-c", "user.name=Test"];
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("what of a git state is news", () => {
	const gone = { state: "gone", branch: "fix/cart", remote: "origin" } as never;
	const pr = (state: string, headRef = "fix/cart") =>
		[{ state, headRef }] as Parameters<typeof newsOf>[1];

	it.each(["merged", "open", "draft"])(
		"a branch deleted with its own pull request %s is the merge's end, no news",
		(state) => expect(newsOf(gone, pr(state))).toBeNull(),
	);

	it.each<[string, Parameters<typeof newsOf>[1]]>([
		["it has no pull request", []],
		["its pull request was closed unmerged", pr("closed")],
		["its host could not be read", pr("unknown")],
		["only another branch was merged", pr("merged", "fix/till")],
	])("a deleted branch is news when %s", (_when, prs) =>
		expect(newsOf(gone, prs)).toBe(gone),
	);

	it("any other state stands, merged or not", () => {
		const conflict = { state: "conflict", op: "merge", files: ["a"], count: 1 } as never;
		expect(newsOf(conflict, pr("merged"))).toBe(conflict);
		expect(newsOf(null, pr("merged"))).toBeNull();
	});
});

describe("git state", () => {
	const dirs: string[] = [];
	const tmp = (prefix: string) => {
		const d = mkdtempSync(join(tmpdir(), prefix));
		dirs.push(d);
		return d;
	};
	const commit = (dir: string, file: string, content: string) => {
		writeFileSync(join(dir, file), content);
		git(dir, "add", file);
		git(dir, ...ident, "commit", "-q", "-m", `${file} ${content}`);
	};
	const repo = (branch = "main") => {
		const dir = tmp("pl-gs-");
		git(dir, "init", "-q", "-b", branch);
		commit(dir, "a.txt", "v1");
		return dir;
	};

	afterEach(() => {
		vi.useRealTimers();
		forgetGitState();
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	it("answers a workspace from one read for 15 seconds, and reads again after or once forgotten", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
		const dir = repo();
		const ws = {
			layout: "single" as const,
			cwd: dir,
			repos: [
				{
					name: "repo",
					dir,
					sourceKind: "folder" as const,
					url: dir,
					subPath: null,
					connectionId: null,
					head: git(dir, "rev-parse", "HEAD"),
					branch: "main",
				},
			],
		};
		const first = workspaceGitState(ws);
		expect(workspaceGitState(ws)).toBe(first);
		expect(await first).toBeNull();
		vi.setSystemTime(1_014_999);
		expect(workspaceGitState(ws)).toBe(first);
		vi.setSystemTime(1_015_000);
		const second = workspaceGitState(ws);
		expect(second).not.toBe(first);
		expect(await second).toBeNull();
		forgetGitState();
		const third = workspaceGitState(ws);
		expect(third).not.toBe(second);
		expect(await third).toBeNull();
	});

	it("a cached remote reading of a different branch says nothing about this one", async () => {
		const dir = repo("feature");
		setRemoteHead(dir, {
			branch: "someone-else",
			remote: "origin",
			exists: true,
			sha: "a".repeat(40),
			forcePushed: true,
			source: "host",
			at: Date.now(),
		});

		expect(await readGitState(dir)).toBeNull();
	});

	it("the complete thread context hides a legacy URL in the second repository and identifies its conflict", async () => {
		const conflicted = repo();
		git(conflicted, "checkout", "-q", "-b", "other");
		commit(conflicted, "a.txt", "theirs");
		git(conflicted, "checkout", "-q", "main");
		commit(conflicted, "a.txt", "ours");
		try {
			git(conflicted, ...ident, "merge", "other");
		} catch {}
		const clean = repo();
		const id = "11111111-2222-3333-4444-555555555555";
		const legacy = "https://user:tok3n@github.com/acme/x.git?token=abc123";
		const workspace = JSON.stringify({
			layout: "multi",
			cwd: clean,
			repos: [clean, conflicted].map((dir, index) => ({
				name: index === 0 ? "other" : legacy,
				url: index === 0 ? "https://github.com/acme/other.git" : legacy,
				sourceKind: "url", dir, head: git(dir, "rev-parse", "HEAD"),
				branch: "main", services: [], subPath: null, connectionId: null,
			})),
		});
		const service = new ThreadContextService(
			{
				thread: {
					findUnique: async () => ({
						id, workspace, title: "Test", status: "running",
						harness: "claude-code", model: "opus", effort: "high", usage: null,
					}),
					findMany: async () => [],
				},
				threadEvent: { findFirst: async () => null, findMany: async () => [] },
			} as never,
			{ stored: async () => [], ownPrIds: async () => [] } as never,
			{ listForRun: async () => [] } as never,
		);
		const response = await service.context(id, false);
		expect(JSON.stringify(response)).not.toMatch(/tok3n|abc123|user:|https?:\/\//);
		const ctx = ThreadContextSchema.parse(response);
		expect(ctx.machine.isOwner).toBe(false);
		expect(ctx.workspace?.repos.map((r) => r.name)).toEqual(["other", "repo-2"]);
		expect(ctx.git).toMatchObject({
			state: "conflict", op: "merge", files: ["a.txt"], repository: "repo-2",
		});
	});
});
