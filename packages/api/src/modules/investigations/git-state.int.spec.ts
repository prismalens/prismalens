// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "@prismalens/config/held-files";
import type { RunWorkspace } from "@prismalens/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetGitState, readGitState, workspaceGitState } from "./git-state.js";
import { setRemoteHead } from "./remote-heads.js";

vi.setConfig({ testTimeout: 30_000 });

const ident = ["-c", "user.email=test@test.local", "-c", "user.name=Test"];
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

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
		forgetGitState();
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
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

	it("a legacy workspace repo name carrying a URL with a token and query never reaches the state's repository", async () => {
		const conflicted = repo();
		git(conflicted, "checkout", "-q", "-b", "other");
		commit(conflicted, "a.txt", "theirs");
		git(conflicted, "checkout", "-q", "main");
		commit(conflicted, "a.txt", "ours");
		try {
			git(conflicted, ...ident, "merge", "other");
		} catch {}
		const clean = repo();
		const ws = {
			layout: "multi",
			cwd: conflicted,
			repos: [
				{
					name: "https://user:tok3n@github.com/acme/x.git?token=abc123",
					url: "https://user:tok3n@github.com/acme/x.git?token=abc123",
					sourceKind:"url",
					dir: conflicted,
				},
				{ name: "other", dir: clean },
			],
		} as unknown as RunWorkspace;

		const state = await workspaceGitState(ws);

		expect(state).toMatchObject({ state: "conflict", op: "merge", files: ["a.txt"] });
		expect(state?.repository).not.toMatch(/tok3n|abc123|user:|https?:\/\//);
		expect(state?.repository).toBe("repo-1");
	});
});
