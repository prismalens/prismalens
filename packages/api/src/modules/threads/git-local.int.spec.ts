// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {GitCredential} from "../../core/harness/git-credential.js";
import {pushHead} from "./git-host-write.js";
import { commitFiles, createBranch, gitPreview } from "./git-local.js";

vi.setConfig({ testTimeout: 15_000 });

// Linux copyFile gives the copy a fresh mtime; Windows keeps the source's. Emulate Linux for the racy-index test.
const linuxCopy = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...real,
		default: real,
		copyFile: async (src: string, dest: string, mode?: number) => {
			await real.copyFile(src, dest, mode);
			if (linuxCopy.on && String(dest).endsWith("index.lock")) {
				const now = new Date();
				await real.utimes(dest, now, now);
			}
		},
	};
});

let root: string;
let repo: string;

const git = (...args: string[]) =>
	execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: process.env }).trim();
const write = (name: string, body: string) => {
	mkdirSync(join(repo, name, ".."), { recursive: true });
	writeFileSync(join(repo, name), body);
};
const head = () => git("rev-parse", "HEAD");
const committed = (sha: string) => git("show", "--name-only", "--format=", sha).split("\n").filter(Boolean).sort();
const hook = (name: string, body: string) => {
	const path = join(repo, ".git", "hooks", name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
};

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-git-local-"));
	const home = join(root, "home");
	const scratch = join(root, "tmp");
	mkdirSync(home);
	mkdirSync(scratch);
	writeFileSync(join(home, ".gitconfig"), "");
	for (const [k, v] of Object.entries({
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: join(home, "xdg"),
		TMPDIR: scratch,
		TEMP: scratch,
		TMP: scratch,
		GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
	}))
		vi.stubEnv(k, v);
	for (const k of Object.keys(process.env))
		if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|CONFIG_COUNT|CONFIG_PARAMETERS|AUTHOR_|COMMITTER_)/.test(k))
			vi.stubEnv(k, undefined);
	repo = join(root, "repo");
	execFileSync("git", ["init", "-b", "main", repo], { env: process.env });
	git("config", "user.name", "Test User");
	git("config", "user.email", "test@example.com");
	git("config", "core.autocrlf", "false");
	write("a.txt", "a0\n");
	write("b.txt", "b0\n");
	write("c.txt", "c0\n");
	git("add", ".");
	git("commit", "-m", "initial");
});

afterEach(() => {
	linuxCopy.on = false;
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

it("pushes the exact SHA to a local remote and rejects a pushInsteadOf redirect",async()=>{
 const target=join(root,"remote.git").replaceAll("\\","/");
 git("init","-q","--bare","-b","main",target);
 const credential=new GitCredential({source:"machine",label:"machine git (ssh keys)",via:"ssh keys"});
 await pushHead(repo,target,"feat",head(),credential);
 expect(git("--git-dir="+target,"rev-parse","refs/heads/feat")).toBe(head());
 git("config","url."+target+".pushInsteadOf","https://example.com/shop.git");
 await expect(pushHead(repo,"https://example.com/shop.git","other",head(),credential)).rejects.toThrow("Git rewrites the destination.");
 expect(git("--git-dir="+target,"branch","--list","other")).toBe("");
});
describe("gitPreview", () => {
	it("lists modified and untracked files, and names the branch", async () => {
		write("a.txt", "a1\n");
		write("new/d.txt", "d\n");
		const p = await gitPreview(repo);
		expect([...p.files].sort()).toEqual(["a.txt", "new/d.txt"]);
		expect(p.branch).toBe("main");
		expect(typeof p.message).toBe("string");
		expect(p.revision).toMatch(/\S/);
	});

	it("keeps the revision while nothing changes and moves it when a listed file's content changes", async () => {
		write("a.txt", "a1\n");
		const first = await gitPreview(repo);
		expect((await gitPreview(repo)).revision).toBe(first.revision);
		write("a.txt", "a2\n");
		expect((await gitPreview(repo)).revision).not.toBe(first.revision);
	});

	it("lists nothing on a clean tree", async () => {
		expect((await gitPreview(repo)).files).toEqual([]);
	});
});

describe("commitFiles", () => {
	it("commits only the selected files, tracked and untracked, and leaves the rest uncommitted", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		write("new.txt", "n\n");
		write("other-new.txt", "o\n");
		const p = await gitPreview(repo);
		const before = head();
		await commitFiles(repo, { files: ["a.txt", "new.txt"], revision: p.revision, message: "pick two" });
		expect(git("rev-parse", "HEAD~1")).toBe(before);
		expect(committed("HEAD")).toEqual(["a.txt", "new.txt"]);
		expect(git("log", "-1", "--format=%s")).toBe("pick two");
		expect(git("show", "HEAD:a.txt")).toBe("a1");
		const left = git("status", "--porcelain").split("\n").map((l) => l.trim()).sort();
		expect(left).toEqual(["?? other-new.txt", "M b.txt"]);
	});

	it("leaves an unrelated staged file staged and out of the commit", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		git("add", "b.txt");
		const p = await gitPreview(repo);
		await commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "only a" });
		expect(committed("HEAD")).toEqual(["a.txt"]);
		expect(git("diff", "--cached", "--name-only")).toBe("b.txt");
		expect(git("show", ":b.txt")).toBe("b1");
	});

	it("keeps a same-size edit of an unselected file modified when the index is racy", async () => {
		linuxCopy.on = true;
		const T = 1_700_000_000;
		const stamp = (name: string) => utimesSync(join(repo, name), T, T);
		const entryMtime = () => /mtime: (\d+:\d+)/.exec(git("ls-files", "--debug", "b.txt"))?.[1];
		const status = () => git("--no-optional-locks", "status", "--porcelain");
		git("config", "core.trustctime", "false");
		git("config", "core.fsmonitor", "false");
		git("config", "core.untrackedCache", "false");
		write("b.txt", "b0\n");
		stamp("b.txt");
		git("update-index", "--refresh");
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		stamp("b.txt");
		stamp(".git/index");
		const racy = () => {
			expect(entryMtime()).toBe(`${T}:0`);
			expect(statSync(join(repo, "b.txt")).mtimeMs).toBe(T * 1000);
			expect(statSync(join(repo, ".git", "index")).mtimeMs).toBe(T * 1000);
			expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("b1\n");
			expect(git("show", ":b.txt")).toBe("b0");
		};
		racy();
		expect(status().split("\n").map((l) => l.trim()).sort()).toEqual(["M a.txt", "M b.txt"]);
		racy();
		const p = await gitPreview(repo);
		expect(p.files).toEqual(["a.txt", "b.txt"]);
		racy();
		await commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "only a" });
		expect(committed("HEAD")).toEqual(["a.txt"]);
		expect(git("show", "HEAD:b.txt")).toBe("b0");
		expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("b1\n");
		expect(status()).toBe("M b.txt");
	});

	it("refuses a selected file whose content changed after the preview, and commits nothing", async () => {
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		write("a.txt", "a-edited-later\n");
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "stale" })).rejects.toThrow(/changed/);
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("refuses when HEAD moved after the preview", async () => {
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		git("commit", "--allow-empty", "-m", "someone else");
		const moved = head();
		expect(moved).not.toBe(p.head);
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "stale" })).rejects.toThrow(/changed/);
		expect(head()).toBe(moved);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("refuses a file that was not in the preview", async () => {
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		expect(p.files).toEqual(["a.txt"]);
		await expect(commitFiles(repo, { files: ["b.txt"], revision: p.revision, message: "x" })).rejects.toThrow(/changed/);
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("runs the pre-commit hook", async () => {
		hook("pre-commit", 'echo ran > "$(git rev-parse --git-dir)/hook-ran"');
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		await commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "hooked" });
		expect(readFileSync(join(repo, ".git", "hook-ran"), "utf8").trim()).toBe("ran");
	});

	it("rejects and commits nothing when a hook fails, leaving the changes in place", async () => {
		hook("pre-commit", "echo blocked >&2; exit 1");
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "nope" })).rejects.toThrow(/blocked/);
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("refuses a native pre-commit hook that stages a file outside the selection, and keeps HEAD", async () => {
		hook("pre-commit", "git add b.txt");
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		const p = await gitPreview(repo);
		const before = head();
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "sneaky" })).rejects.toThrow();
		expect(head()).toBe(before);
		expect(git("ls-tree", "-r", "--name-only", "HEAD").split("\n")).toEqual(["a.txt", "b.txt", "c.txt"]);
		expect(git("show", "HEAD:b.txt")).toBe("b0");
		expect(git("log", "--format=%s")).toBe("initial");
	});

	it("preserves an unselected change committed after review validation and before commit starts", async () => {
		write("b.txt", "from another terminal\n");
		git("add", "b.txt");
		const external = git("commit-tree", git("write-tree"), "-p", "HEAD", "-m", "from another terminal");
		git("reset", "-q", "--", "b.txt");
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		expect(p.files).toEqual(["a.txt", "b.txt"]);
		// Only the index write dropping the omitted file has just a.txt staged.
		hook("post-index-change", `if [ "$(git diff --cached --name-only)" = a.txt ]; then
			git update-ref refs/heads/main ${external} ${p.head}
		fi`);
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "ours" })).rejects.toThrow("The branch changed.");
		expect(git("rev-parse", "refs/heads/main")).toBe(external);
		expect(git("show", "HEAD:b.txt")).toBe("from another terminal");
		expect(git("show", "HEAD:a.txt")).toBe("a0");
		expect(git("log", "--format=%s", "main")).toBe("from another terminal\ninitial");
	});

	it("keeps a file staged by the user while the commit runs", async () => {
		hook("pre-commit", 'touch .git/hook-started; i=0; while [ ! -f .git/hook-go ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done');
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		const p = await gitPreview(repo);
		const running = commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "only a" });
		const started = join(repo, ".git", "hook-started");
		for (let i = 0; i < 200 && !existsSync(started); i++) await new Promise((r) => setTimeout(r, 50));
		expect(existsSync(started)).toBe(true);
		git("add", "b.txt");
		writeFileSync(join(repo, ".git", "hook-go"), "");
		await running;
		expect(committed("HEAD")).toEqual(["a.txt"]);
		expect(git("diff", "--cached", "--name-only")).toBe("b.txt");
		expect(git("show", ":b.txt")).toBe("b1");
	});

	it("preserves newer staging of a selected file while a hook runs",async()=>{
 const before=head();
 write("a.txt","reviewed\n");
 const p=await gitPreview(repo);
 hook("pre-commit", 'echo newer > a.txt; GIT_INDEX_FILE="$PWD/.git/index" git add a.txt');
 await expect(commitFiles(repo,{files:["a.txt"],revision:p.revision,message:"selected"})).rejects.toThrow("The branch or staged files changed.");
 expect(head()).toBe(before);
 expect(git("show",":a.txt")).toBe("newer");
 });
 it("honours a commit-msg hook that rejects the message", async () => {
		hook("commit-msg", "exit 1");
		write("a.txt", "a1\n");
		const p = await gitPreview(repo);
		const before = head();
		await expect(commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "bad" })).rejects.toThrow();
		expect(head()).toBe(before);
	});

	it("on a detached HEAD, a selection with a branch creates that branch with the selected files and leaves the original branch where it was", async () => {
		const original = head();
		git("checkout", "--detach");
		write("a.txt", "a1\n");
		write("new.txt", "b1\n");
		const p = await gitPreview(repo);
		await commitFiles(repo, { files: ["a.txt"], revision: p.revision, message: "from detached", branch: "feat/detached" });
		expect(git("branch", "--show-current")).toBe("feat/detached");
		expect(git("rev-parse", "main")).toBe(original);
		expect(git("rev-parse", "feat/detached~1")).toBe(original);
		expect(committed("feat/detached")).toEqual(["a.txt"]);
		expect(git("log", "-1", "--format=%s", "feat/detached")).toBe("from detached");
		expect(git("status", "--porcelain")).toBe("?? new.txt");
	});
});

describe("createBranch", () => {
	it("creates and switches to the branch at the current commit, keeping working changes", async () => {
		write("a.txt", "a1\n");
		const before = head();
		await createBranch(repo, "feature/x");
		expect(git("branch", "--show-current")).toBe("feature/x");
		expect(head()).toBe(before);
		expect(git("status", "--porcelain")).toBe("M a.txt");
	});

	it("refuses an existing branch without moving it or HEAD", async () => {
		git("branch", "taken");
		write("a.txt", "a1\n");
		git("commit", "-am", "ahead");
		const taken = git("rev-parse", "taken");
		await expect(createBranch(repo, "taken")).rejects.toThrow();
		expect(git("rev-parse", "taken")).toBe(taken);
		expect(git("branch", "--show-current")).toBe("main");
	});

	it.each(["bad name", "-d", "--orphan", "a..b", "x.lock", "", "ref~1", "-", "--force"])("refuses the invalid name %j", async (name) => {
		await expect(createBranch(repo, name)).rejects.toThrow();
		expect(git("branch", "--show-current")).toBe("main");
		expect(git("branch", "--format=%(refname:short)")).toBe("main");
	});

});
