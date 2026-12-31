// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Where a new worktree starts, on real repositories whose remote is another folder on this disk. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { NoCommitsError, worktreeBase } from "./worktree-base.js";

vi.setConfig({ testTimeout: 30_000 }); // about 25 git processes a test on Windows (#1154)

let root: string;
let remote: string;
let folder: string;

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
	})
		.toString()
		.trim();
}
function commit(dir: string, text: string): string {
	writeFileSync(join(dir, "a.txt"), text);
	git(dir, "add", "a.txt");
	git(dir, "commit", "-qm", text);
	return git(dir, "rev-parse", "HEAD");
}
const init = (dir: string, branch = "trunk") => git(root, "init", "-q", "-b", branch, dir);

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-base-"));
	openTestHome(root);
	// The machine's own git config must not name a default branch here.
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "no-config"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	remote = join(root, "remote");
	folder = join(root, "folder");
	init(remote);
	commit(remote, "one");
	git(root, "clone", "-q", remote, folder);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("a folder with a remote", () => {
	it("starts from the remote's tip fetched now, and leaves a diverged folder with changes as it was", async () => {
		git(folder, "switch", "-qc", "mine");
		commit(folder, "local work");
		writeFileSync(join(folder, "a.txt"), "not committed");
		writeFileSync(join(folder, "new.txt"), "untracked");
		const stood = () => [
			git(folder, "status", "--porcelain=v2", "--branch"),
			git(folder, "for-each-ref", "refs/heads"),
			readFileSync(join(folder, "a.txt"), "utf8"),
		];
		const before = stood();
		const tip = commit(remote, "two");

		expect(await worktreeBase(folder, { fetch: true })).toEqual({ head: tip, branch: "trunk", remote: "origin" });
		expect(stood()).toEqual(before);
	});

	it("follows a default branch renamed on the remote, also the next time it is offline", async () => {
		git(remote, "branch", "-m", "trunk", "stable");
		const tip = commit(remote, "two");
		const online = await worktreeBase(folder, { fetch: true });
		renameSync(remote, `${remote}-away`);
		const offline = await worktreeBase(folder, { fetch: true });

		expect(online).toEqual({ head: tip, branch: "stable", remote: "origin" });
		expect(offline).toEqual({ ...online, fallback: "remote_unreachable" });
	});

	it("offline with no known remote default, starts from the folder's own default branch, not from the branch it is on", async () => {
		git(folder, "branch", "main");
		const main = git(folder, "rev-parse", "main");
		git(folder, "switch", "-qc", "mine");
		commit(folder, "local work");
		git(folder, "remote", "set-head", "origin", "--delete");
		renameSync(remote, `${remote}-away`);

		expect(await worktreeBase(folder, { fetch: true })).toEqual({
			head: main,
			branch: "main",
			remote: null,
			fallback: "remote_unreachable",
		});
	});

	it("says so when the remote has no commit yet", async () => {
		const empty = join(root, "empty");
		init(empty);
		git(folder, "remote", "set-url", "origin", empty);
		git(folder, "remote", "set-head", "origin", "--delete");

		expect(await worktreeBase(folder, { fetch: true })).toEqual({
			head: git(folder, "rev-parse", "HEAD"),
			branch: "trunk",
			remote: null,
			fallback: "remote_has_no_default",
		});
	});

	it("moves no local branch, though the folder's own fetch rule writes them", async () => {
		git(folder, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
		const mine = commit(folder, "only here");
		git(folder, "switch", "-qc", "feature");
		const tip = commit(remote, "two");

		expect(await worktreeBase(folder, { fetch: true })).toEqual({ head: tip, branch: "trunk", remote: "origin" });
		expect(git(folder, "rev-parse", "trunk")).toBe(mine);
	});

	it("says the fetch failed when git keeps the old tip of a shallow remote, or cannot lock the ref", async () => {
		const known = git(folder, "rev-parse", "origin/trunk");
		commit(remote, "two");
		const tip = commit(remote, "three");
		const shallow = join(root, "shallow");
		git(root, "clone", "-q", "--depth=1", pathToFileURL(remote).href, shallow);
		git(folder, "remote", "set-url", "origin", shallow);
		const stale = { head: known, branch: "trunk", remote: "origin", fallback: "fetch_failed" };
		expect(await worktreeBase(folder, { fetch: true })).toEqual(stale);

		git(folder, "remote", "set-url", "origin", remote);
		const lock = join(folder, ".git", "refs", "remotes", "origin", "trunk.lock");
		writeFileSync(lock, "");
		expect(await worktreeBase(folder, { fetch: true })).toEqual(stale);
		rmSync(lock);
		expect(await worktreeBase(folder, { fetch: true })).toEqual({ head: tip, branch: "trunk", remote: "origin" });
	});

	it("asked not to fetch, answers with the last known tip and asks the remote nothing", async () => {
		const asked = join(root, "asked");
		git(folder, "config", "remote.origin.uploadpack", `touch '${asked.replaceAll("\\", "/")}' && git-upload-pack`);
		await worktreeBase(folder, { fetch: true });
		expect(existsSync(asked)).toBe(true);
		rmSync(asked);
		const known = git(folder, "rev-parse", "origin/trunk");
		commit(remote, "two");

		expect(await worktreeBase(folder, { fetch: false })).toEqual({
			head: known,
			branch: "trunk",
			remote: "origin",
			fallback: "not_fetched",
		});
		expect(git(folder, "rev-parse", "origin/trunk")).toBe(known);
		expect(existsSync(asked)).toBe(false);
	});

	it("gives a folder with no commit of its own the remote's", async () => {
		const fresh = join(root, "fresh");
		init(fresh);
		git(fresh, "remote", "add", "origin", remote);

		expect(await worktreeBase(fresh, { fetch: true })).toEqual({
			head: git(remote, "rev-parse", "HEAD"),
			branch: "trunk",
			remote: "origin",
		});
	});

	it("stopped while it asks, throws the stop's reason instead of falling back", async () => {
		const stop = new AbortController();
		const asked = worktreeBase(folder, { fetch: true, signal: stop.signal });
		stop.abort(new Error("the person stopped it"));
		await expect(asked).rejects.toThrow("the person stopped it");
	});
});

describe("a folder with several remotes", () => {
	let other: string;
	beforeEach(() => {
		other = join(root, "other");
		init(other, "develop");
		commit(other, "other one");
	});

	it("takes `origin`, or the one git is told to prefer", async () => {
		git(folder, "remote", "add", "fork", other);
		expect((await worktreeBase(folder, { fetch: true })).remote).toBe("origin");
		git(folder, "config", "checkout.defaultRemote", "fork");
		expect(await worktreeBase(folder, { fetch: true })).toEqual({
			head: git(other, "rev-parse", "HEAD"),
			branch: "develop",
			remote: "fork",
		});
	});

	it("guesses among none: with no `origin` it starts from the folder's own and says why", async () => {
		git(folder, "remote", "rename", "origin", "a");
		git(folder, "remote", "add", "b", other);
		expect(await worktreeBase(folder, { fetch: true })).toEqual({
			head: git(folder, "rev-parse", "HEAD"),
			branch: "trunk",
			remote: null,
			fallback: "remote_unclear",
		});
	});
});

describe("a folder with no remote", () => {
	let own: string;
	beforeEach(() => {
		own = join(root, "own");
		init(own, "main");
	});

	it("starts from its default branch, though another is checked out", async () => {
		const main = commit(own, "one");
		git(own, "switch", "-qc", "mine");
		commit(own, "two");
		expect(await worktreeBase(own, { fetch: true })).toEqual({
			head: main,
			branch: "main",
			remote: null,
			fallback: "no_remote",
		});
	});

	it("takes the branch `init.defaultBranch` names before `main`", async () => {
		commit(own, "one");
		git(own, "switch", "-qc", "develop");
		const develop = commit(own, "two");
		git(own, "switch", "-q", "main");
		git(own, "config", "init.defaultBranch", "develop");
		expect(await worktreeBase(own, { fetch: true })).toMatchObject({ head: develop, branch: "develop" });
	});

	it("with both `main` and `master`, picks neither and starts from HEAD", async () => {
		commit(own, "one");
		git(own, "branch", "master");
		git(own, "switch", "-qc", "mine");
		const head = commit(own, "two");
		expect(await worktreeBase(own, { fetch: true })).toMatchObject({ head, branch: "mine" });
	});

	it("with no commit, says to make one and makes none itself", async () => {
		const refused = await worktreeBase(own, { fetch: true }).catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(NoCommitsError);
		expect((refused as Error).message).toBe(
			"This repository has no commits yet. Make a first commit, then start the thread.",
		);
		expect(git(own, "for-each-ref")).toBe("");
	});
});
