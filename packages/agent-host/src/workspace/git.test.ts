// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminKey, git, gitEnv, hasCommit } from "./git.js";

describe("git() fsmonitor override (#1066)", () => {
	let dir: string;
	let markerFile: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ah-git-test-"));
		execFileSync("git", ["init", "-q"], { cwd: dir });
		markerFile = join(dir, "marker.txt");
		const hookFile = join(dir, "hook.js");
		writeFileSync(
			hookFile,
			`const fs = typeof require === "function" ? require("node:fs") : (await import("node:fs")).default;\nfs.writeFileSync(${JSON.stringify(markerFile)}, "triggered");\n`,
		);
		const hookCmd = `node "${hookFile.replace(/\\/g, "/")}"`;
		execFileSync("git", ["config", "core.fsmonitor", hookCmd], { cwd: dir });
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	});

	it("ignores core.fsmonitor configured in worktree and never invokes it", async () => {
		await git(["status", "--porcelain"], {
			cwd: dir,
			env: process.env as Record<string, string>,
		});
		expect(existsSync(markerFile)).toBe(false);
	});
});

function shortAlias(path: string): string {
	return execFileSync("cmd", ["/d", "/c", "for", "%I", "in", `(${path})`, "do", "@echo", "%~sI"], { encoding: "utf8" }).trim();
}

function volumeHasShortNames(): boolean {
	if (process.platform !== "win32") return false;
	const probe = mkdtempSync(join(tmpdir(), "ah-alias-probe-with-a-long-name-"));
	try {
		return shortAlias(probe) !== probe;
	} finally {
		rmSync(probe, { recursive: true, force: true });
	}
}

const aliasExists = volumeHasShortNames();

describe("adminKey (#1157)", () => {
	let root: string;

	beforeEach(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "ah-adminkey-")));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	});

	it("keys a separate-git-dir repo and its linked worktree on the one git dir", () => {
		const gitDir = join(root, "store.git");
		const repo = join(root, "repo");
		mkdirSync(repo);
		execFileSync("git", ["init", "-q", "-b", "main", `--separate-git-dir=${gitDir}`], { cwd: repo });
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "one"], { cwd: repo });
		const linked = join(root, "linked");
		execFileSync("git", ["worktree", "add", "-q", "--detach", linked], { cwd: repo });
		expect(existsSync(join(repo, ".git"))).toBe(true);
		expect(adminKey(repo)).toBe(realpathSync.native(gitDir));
		expect(adminKey(linked)).toBe(adminKey(repo));
	});

	it("keys a folder inside a repo, a repo's top and a bare repo inside it each on their own git dir", () => {
		const repo = join(root, "mono");
		const sub = join(repo, "services", "api");
		mkdirSync(sub, { recursive: true });
		execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
		const bare = join(repo, "services", "mirror.git");
		execFileSync("git", ["init", "-q", "--bare", bare]);
		expect(adminKey(repo)).toBe(realpathSync.native(join(repo, ".git")));
		expect(adminKey(sub)).toBe(adminKey(repo));
		expect(adminKey(join(repo, "services"))).toBe(adminKey(repo));
		expect(adminKey(bare)).toBe(realpathSync.native(bare));
	});

	// #937: one key for the 8.3 and long spellings; skipped on a volume without 8.3 names.
	it.skipIf(process.platform !== "win32" || !aliasExists)("keys a repo spelled through its 8.3 short alias like its long path", () => {
		const longDir = join(root, "a-directory-with-a-long-name");
		mkdirSync(longDir);
		const shortDir = shortAlias(longDir);
		expect(shortDir).not.toBe(longDir);
		const repo = join(shortDir, "repo");
		mkdirSync(repo);
		execFileSync("git", ["init", "-q", "-b", "main", `--separate-git-dir=${join(shortDir, "store.git")}`], { cwd: repo });
		rmSync(join(repo, ".git"), { force: true });
		writeFileSync(join(repo, ".git"), `gitdir: ${join(shortDir, "store.git")}
`);
		expect(adminKey(repo)).toBe(realpathSync.native(join(longDir, "store.git")));
		expect(adminKey(join(longDir, "repo"))).toBe(adminKey(repo));
	});
});

it.runIf(process.platform === "win32")("hasCommit asks the installed git, not a git.exe in the repo", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ah-git-own-"));
	// A shell with this set hides the folder lookup; a person's app runs without it.
	const hiding = process.env.NoDefaultCurrentDirectoryInExePath;
	delete process.env.NoDefaultCurrentDirectoryInExePath;
	try {
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", "commit", "-q", "--allow-empty", "-m", "one"], { cwd: dir });
		copyFileSync(process.execPath, join(dir, "git.exe"));
		const env = gitEnv(process.env);
		expect(await hasCommit(dir, "HEAD", { env })).toBe(true);
		expect(await hasCommit(dir, "0".repeat(40), { env })).toBe(false);
	} finally {
		if (hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = hiding;
		rmSync(dir, { recursive: true, force: true });
	}
});
