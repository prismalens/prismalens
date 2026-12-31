// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";
import type { WorktreeBase } from "@prismalens/wire";
import { gitEnv } from "./git-env.js";
import {
	GIT_LS_REMOTE_TIMEOUT_MS,
	GIT_TIMEOUT_MS,
	GitSpawnError,
	remoteGitEnv,
	spawnGit,
} from "./git-spawn.js";

type BaseFallback = NonNullable<WorktreeBase["fallback"]>;

/** A base with the full commit it is at. */
export interface BaseCommit extends WorktreeBase {
	head: string;
}

const HEADS = "refs/heads/";

/**
 * Where a new worktree of a folder starts: the remote's default branch, fetched now. Without it, the
 * remote's default as last fetched, then the folder's own default branch, then its HEAD. The folder's
 * files, index and branches are never touched; only the remote's tracking refs move, as in any fetch.
 */
export async function worktreeBase(
	repo: string,
	opts: { fetch: boolean; signal?: AbortSignal },
): Promise<BaseCommit> {
	const { signal } = opts;
	const git = localGit(repo, signal);
	const picked = await remoteOf(git);
	if ("why" in picked)
		return { ...(await ownDefault(git)), fallback: picked.why };
	const { remote } = picked;
	let fallback: BaseFallback = "not_fetched";
	if (opts.fetch) {
		const got = await fetchDefault(repo, remote, signal);
		if (typeof got !== "string") return got;
		fallback = got;
	}
	const known = await lastKnownDefault(git, remote);
	return { ...(known ?? (await ownDefault(git))), fallback };
}

/** Where a folder's refs are: every linked worktree of a repository shares one. */
export async function refsDirOf(repo: string): Promise<string> {
	const dir = await localGit(repo)("rev-parse", "--git-common-dir");
	return dir ? resolve(repo, dir) : repo;
}

type Git = (...args: string[]) => Promise<string | null>;

/** A local read: its trimmed output, or null when git says no. A timeout or a stop still throws. */
function localGit(repo: string, signal?: AbortSignal): Git {
	return async (...args) => {
		try {
			const { stdout } = await spawnGit(args, {
				cwd: repo,
				env: gitEnv({ source: "machine" }),
				timeoutMs: GIT_TIMEOUT_MS,
				...(signal ? { signal } : {}),
			});
			return stdout.trim();
		} catch (e) {
			if (e instanceof GitSpawnError && e.exitCode !== null) return null;
			throw e;
		}
	};
}

/** The one remote, the one git is told to prefer, or `origin`; several others are never guessed among. */
async function remoteOf(
	git: Git,
): Promise<{ remote: string } | { why: BaseFallback }> {
	const remotes = ((await git("remote")) ?? "").split(/\r?\n/).filter(Boolean);
	const [only] = remotes;
	if (!only) return { why: "no_remote" };
	if (remotes.length === 1) return { remote: only };
	const preferred = await git("config", "--get", "checkout.defaultRemote");
	const remote = [preferred, "origin"].find((r) => r && remotes.includes(r));
	return remote ? { remote } : { why: "remote_unclear" };
}

async function fetchDefault(
	repo: string,
	remote: string,
	signal?: AbortSignal,
): Promise<BaseCommit | BaseFallback> {
	const git = localGit(repo, signal);
	const env = await remoteGitEnv({ source: "machine" }, repo);
	const ask = (args: string[], timeoutMs: number) =>
		spawnGit(args, {
			cwd: repo,
			env,
			timeoutMs,
			...(signal ? { signal } : {}),
		});
	let failed: BaseFallback = "remote_unreachable";
	try {
		const { stdout } = await ask(
			["ls-remote", "--symref", "--", remote, "HEAD"],
			GIT_LS_REMOTE_TIMEOUT_MS,
		);
		const branch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(stdout)?.[1];
		const named = /^([0-9a-f]{40,64})\tHEAD$/m.exec(stdout)?.[1];
		if (!branch || !named) return "remote_has_no_default";
		failed = "fetch_failed";
		const tracking = `refs/remotes/${remote}/${branch}`;
		const tip = () =>
			git("rev-parse", "--verify", "--quiet", `${tracking}^{commit}`);
		const before = await tip();
		await ask(
			[
				"-c",
				"maintenance.auto=false",
				"-c",
				"gc.auto=0",
				"fetch",
				"--quiet",
				"--no-tags",
				"--no-write-fetch-head",
				"--no-recurse-submodules",
				// Without it git also applies the folder's own fetch rules, which may name local branches.
				"--refmap=",
				"--",
				remote,
				`+${HEADS}${branch}:${tracking}`,
			],
			GIT_TIMEOUT_MS,
		);
		const head = await tip();
		// git exits 0 when it refuses a shallow remote's tip; one that moved since it was named is newer.
		if (!head || (head === before && head !== named)) return failed;
		// Kept for the next time it cannot be reached; another git holding the ref only loses that.
		await git("symbolic-ref", `refs/remotes/${remote}/HEAD`, tracking);
		return { head, branch, remote };
	} catch (e) {
		if (signal?.aborted) throw signal.reason;
		if (e instanceof GitSpawnError) return failed;
		throw e;
	}
}

async function lastKnownDefault(
	git: Git,
	remote: string,
): Promise<BaseCommit | null> {
	const prefix = `refs/remotes/${remote}/`;
	const ref = await git("symbolic-ref", "--quiet", `${prefix}HEAD`);
	if (!ref?.startsWith(prefix)) return null;
	const head = await git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
	return head ? { head, branch: ref.slice(prefix.length), remote } : null;
}

/** The folder's own default branch, or its HEAD when nothing names one. */
async function ownDefault(git: Git): Promise<BaseCommit> {
	const configured = await git("config", "--get", "init.defaultBranch");
	const names = [...new Set([configured, "main", "master"])].filter(
		(name) => name !== null && name !== "",
	);
	const refs = await git(
		"for-each-ref",
		"--format=%(objectname) %(refname)",
		...names.map((name) => `${HEADS}${name}`),
	);
	const tips = new Map(
		(refs ?? "").split(/\r?\n/).map((line) => {
			const [head = "", ref = ""] = line.split(" ");
			return [ref, head];
		}),
	);
	const found: BaseCommit[] = [];
	for (const branch of names) {
		const head = tips.get(`${HEADS}${branch}`);
		if (!head) continue;
		const base = { head, branch, remote: null };
		if (branch === configured) return base;
		found.push(base);
	}
	// Both names in one repository: neither is known to be the default.
	const [only, other] = found;
	if (only && !other) return only;
	// The commit comes from the ref just read: a checkout between the calls can't pair them wrong.
	const on = await git("symbolic-ref", "--quiet", "HEAD");
	const head = await git(
		"rev-parse",
		"--verify",
		"--quiet",
		`${on ?? "HEAD"}^{commit}`,
	);
	if (!head) throw new NoCommitsError();
	return {
		head,
		branch: on?.startsWith(HEADS) ? on.slice(HEADS.length) : null,
		remote: null,
	};
}

/** Nothing to start from: no commit in the folder, and none its remote could give. */
export class NoCommitsError extends Error {
	constructor() {
		super(
			"This repository has no commits yet. Make a first commit, then start the thread.",
		);
	}
}
