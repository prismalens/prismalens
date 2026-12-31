// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
	type HookResult,
	MIRROR_CLONED,
	MIRROR_TIPS,
} from "@prismalens/agent-host";
import type { WorktreeBase } from "@prismalens/wire";
import { rename, rmSync } from "../../host/config/held-files.js";
import { getAppDataDir } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import {
	type GitCredential,
	MACHINE_CREDENTIAL,
	repoLabel,
	repoPath,
	shownRepoUrl,
	UNSHOWN_REPO,
	urlHost,
} from "./git-credential.js";
import { fetchMirror } from "./git-credentialed.js";
import { gitEnv } from "./git-env.js";
import { diagnoseGitFailure, GitFailure } from "./git-failure.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	GIT_TIMEOUT_MS,
	GitMissingError,
	GitSpawnError,
	outsideRepository,
	remoteGitEnv,
	spawnGit,
} from "./git-spawn.js";
import { mirrorRoot } from "./mirror-location.js";
import { addRunWorktree } from "./run-worktree.js";
import { type BaseCommit, refsDirOf, worktreeBase } from "./worktree-base.js";

export { tokenUsernameFor } from "./git-credential.js";

export type RepoSourceKind = "folder" | "url";

export interface RepoSource {
	kind: RepoSourceKind;
	/** An absolute folder path, or a git URL (https, ssh, scp-style). */
	source: string;
	defaultBranch?: string | null;
	/** Checked out as this branch, instead of the run's own. */
	branch?: string;
	/** Who git authenticates as; absent means the machine's own git. */
	credential?: GitCredential;
}

export interface SourceCheck {
	branch: string | null;
	head: string;
}

export interface FolderCheck extends SourceCheck {
	/** The repository's top level, which is what a snapshot clones. */
	root: string;
	/** Where the given folder sits inside it, "" at the top. */
	prefix: string;
}

export interface Snapshot {
	path: string;
	head: string;
	branch: string | null;
	/** The source's branch this snapshot was cut from; a worktree itself sits on none. */
	from?: string | null;
	/** Where a folder's new worktree started; absent when it was pinned to a commit. */
	base?: WorktreeBase;
	/** A folder's worktree: the lock reason naming this attempt (#918). */
	lock?: string;
	/** The setup command the run workspace settings name, when one ran (#925). */
	setup?: HookResult;
}

/** git found no repository at or above the folder: it adds as a plain Folder project (#1020). */
export class PlainFolderError extends Error {
	constructor(folder: string) {
		super(`Not in a git repository: ${folder}`);
	}
}

/** A repo git found but could not read a commit in (none yet, say); where it sits is still known. */
export class NoHeadError extends Error {
	constructor(
		message: string,
		readonly root: string,
		readonly prefix: string,
	) {
		super(message);
	}
}

const URL_LIKE = /^(https?:\/\/|ssh:\/\/|git:\/\/|[\w.-]+@[\w.-]+:)/;

/** Folder or URL; anything else is refused before git sees it. */
export function classifySource(input: string): {
	kind: RepoSourceKind;
	source: string;
} {
	const trimmed = input.trim();
	// A leading dash would reach git as an option: `-uCMD@host:x` passes the URL test.
	if (trimmed.startsWith("-"))
		throw new Error("Repository must not start with '-'");
	const expanded =
		trimmed === "~"
			? homedir()
			: trimmed.startsWith("~/")
				? join(homedir(), trimmed.slice(2))
				: trimmed;
	if (isAbsolute(expanded))
		return { kind: "folder", source: resolve(expanded) };
	if (URL_LIKE.test(trimmed)) {
		if (hasEmbeddedSecret(trimmed))
			throw new Error(
				"Repository URL must not carry credentials; add a Git host token in Settings instead",
			);
		// A URL's `#` is a fragment; in an scp path it is a path character, but `?` is refused either way (#848).
		if (
			/^[a-z]+:\/\//i.test(trimmed) ? /[?#]/.test(trimmed) : /\?/.test(trimmed)
		)
			throw new Error(
				"Repository URL must not carry a query string or fragment; add a Git host token in Settings instead",
			);
		return { kind: "url", source: trimmed };
	}
	throw new Error(
		"Repository must be an absolute folder path or a git URL (https://, ssh://, git@host:owner/repo)",
	);
}

/** "owner/repo" for a URL, the folder name for a path. */
export function displayNameFor(kind: RepoSourceKind, source: string): string {
	if (kind === "folder") return basename(source);
	// Named from the shown address, so a credential nested in a path never becomes a name (#938).
	const shown = shownRepoUrl(kind, source);
	if (shown === UNSHOWN_REPO) return UNSHOWN_REPO;
	return urlSegments(shown).slice(-2).join("/") || shown;
}

export function mirrorPathFor(url: string, root = mirrorRoot()): string {
	const u = new URL(url.replace(/^([\w.-]+)@([^:]+):/, "ssh://$1@$2/"));
	const segments = urlSegments(url).map((s) =>
		s.replace(/[^A-Za-z0-9._-]/g, "_"),
	);
	const host = u.hostname.replace(/[^A-Za-z0-9._-]/g, "_");
	const name = segments.pop() ?? "repo";
	// The readable part is lossy (port dropped, characters folded); the hash keeps two remotes apart.
	const hash = createHash("sha256").update(url).digest("hex").slice(0, 12);
	return join(root, host, ...segments, `${name}-${hash}.git`);
}

/** https://user:token@host leaks through the mirror's config and logs; ssh://git@host is a username, not a secret. */
function hasEmbeddedSecret(url: string): boolean {
	if (!/^[a-z]+:\/\//.test(url)) return false;
	const u = new URL(url);
	return (
		u.password !== "" || (/^https?:$/.test(u.protocol) && u.username !== "")
	);
}

function urlSegments(url: string): string[] {
	const u = new URL(url.replace(/^([\w.-]+)@([^:]+):/, "ssh://$1@$2/"));
	return u.pathname
		.replace(/\.git$/, "")
		.split("/")
		.filter(Boolean);
}

/** A git error a person can act on: the taxonomy for a remote call, git's own text otherwise. */
export function remoteFailure(err: unknown, src: RepoSource): Error {
	if (err instanceof GitFailure || err instanceof GitMissingError) return err;
	const url = src.credential?.effectiveUrl ?? src.source;
	const host = urlHost(url) ?? url;
	if (err instanceof GitSpawnError && err.timedOut)
		return new GitFailure(
			"unreachable",
			`Could not reach ${host}: ${err.message}.`,
		);
	if (err instanceof GitSpawnError)
		return diagnoseGitFailure({
			stderr: err.stderr || err.message,
			credential: (src.credential ?? MACHINE_CREDENTIAL).display,
			host,
			repo: repoPath(url),
			sshAuthSockSet: !!process.env.SSH_AUTH_SOCK,
		});
	return err instanceof Error ? err : new Error(String(err));
}

export class RepoSourceService {
	private readonly logger = new Logger(RepoSourceService.name);
	private readonly inFlight = new Map<string, Promise<string>>();
	private readonly pathTail = new Map<string, Promise<string>>();
	private readonly folderBases = new Map<string, Promise<BaseCommit>>();
	private readonly refsTail = new Map<string, Promise<BaseCommit>>();

	/** What save shows: the branch and commit the next snapshot would take, or why git could not. */
	async validate(src: RepoSource): Promise<SourceCheck> {
		if (src.kind === "folder") return this.checkFolder(src.source);
		const mirror = await this.ensureMirror(src);
		return this.headOf(mirror, src.defaultBranch, true);
	}

	/** Whether git can read a URL now, copying nothing. */
	async reach(src: RepoSource): Promise<void> {
		const input = (src.credential ?? MACHINE_CREDENTIAL).envInput(src.source);
		let refs: string;
		try {
			({ stdout: refs } = await spawnGit(
				["ls-remote", "--", src.source, "HEAD"],
				{
					...outsideRepository(await remoteGitEnv(input)),
					timeoutMs: GIT_PROBE_TIMEOUT_MS,
				},
			));
		} catch (err) {
			throw remoteFailure(err, src);
		}
		if (!refs.trim()) throw new Error("That repository has no commits yet.");
	}

	/** A folder may sit inside a repo; git clones only a top level, so the rest becomes the sub-path. */
	async checkFolder(folder: string): Promise<FolderCheck> {
		if (!existsSync(folder)) throw new Error(`No such folder: ${folder}`);
		if (!statSync(folder).isDirectory())
			throw new Error(`Not a folder: ${folder}`);
		let stdout: string;
		try {
			({ stdout } = await spawnGit(
				["rev-parse", "--show-toplevel", "--show-prefix"],
				{
					cwd: folder,
					env: gitEnv({ source: "machine" }),
					timeoutMs: GIT_TIMEOUT_MS,
				},
			));
		} catch (err) {
			if (
				err instanceof GitSpawnError &&
				err.exitCode === 128 &&
				/not a git repository/i.test(err.stderr)
			)
				throw new PlainFolderError(folder);
			throw err instanceof Error ? new Error(err.message) : err;
		}
		const [root = folder, rawPrefix = ""] = stdout.split("\n");
		const prefix = rawPrefix.replace(/\/$/, "");
		try {
			return { ...(await this.headOf(root)), root, prefix };
		} catch (err) {
			throw new NoHeadError((err as Error).message, root, prefix);
		}
	}

	/**
	 * {@link runBase}, or commit `at`, at `dest`: a locked worktree of a folder (#918), a clone of a URL's mirror.
	 * `signal` kills this run's git; a mirror refresh shared with other callers keeps going, this caller just stops waiting.
	 * `at` pins it to that commit (a follow-up rebuilds the first run's workspace, #747); `runId` names the lock.
	 */
	async snapshot(
		src: RepoSource,
		dest: string,
		signal?: AbortSignal,
		at?: string,
		runId?: string,
		onOutput?: (chunk: string) => void,
	): Promise<Snapshot> {
		signal?.throwIfAborted();
		const mirror = src.kind === "url";
		const base = at ? null : await this.runBase(src, signal);
		const repo =
			base?.repo ??
			(mirror ? await abortable(this.ensureMirror(src), signal) : src.source);
		const tip = base?.tip ?? null;
		const commit = at ?? (tip as SourceCheck).head;
		if (at && !(await this.hasCommit(repo, at, signal)))
			throw new Error(`Commit ${at} could not be checked out from this source`);
		let added: { lock: string; setup?: HookResult };
		try {
			added = await addRunWorktree(repo, dest, commit, runId ?? dest, signal, {
				mirror,
				...(src.branch ? { branch: src.branch } : {}),
				...(onOutput ? { onOutput } : {}),
			});
		} catch (err) {
			if (signal?.aborted) throw signal.reason;
			throw err instanceof Error ? new Error(err.message) : err;
		}
		// A clone's origin is the mirror: refuse local-path push and fetch from the run (#676).
		if (mirror && statSync(join(dest, ".git")).isDirectory())
			await this.git(
				["-C", dest, "config", "protocol.file.allow", "never"],
				undefined,
				signal,
			);
		const check = await this.headOf(dest);
		this.logger.info(
			`snapshot ${repoLabel(src.source)} at ${check.head.slice(0, 12)} → ${dest}`,
		);
		return {
			path: dest,
			...check,
			branch: check.branch ?? (mirror ? (tip?.branch ?? null) : null),
			from: tip?.branch ?? null,
			...(base?.base ? { base: base.base } : {}),
			...added,
		};
	}

	/**
	 * What a run's copy starts from: the default branch of a folder's remote, a URL's default branch
	 * on its mirror (#925). `fetch: false` reads what is on disk without asking the remote; a mirror
	 * not yet cloned is cloned once (#1239).
	 */
	async runBase(
		src: RepoSource,
		signal?: AbortSignal,
		opts: {
			fetch?: boolean;
			onMissing?: () => Promise<{ repo: string; tip: SourceCheck }>;
		} = {},
	): Promise<{ repo: string; tip: SourceCheck; base?: WorktreeBase }> {
		const mirror = src.kind === "url";
		if (!mirror) {
			const { head, ...base } =
				opts.fetch === false
					? await worktreeBase(src.source, {
							fetch: false,
							...(signal ? { signal } : {}),
						})
					: await abortable(this.folderBase(src.source), signal);
			return { repo: src.source, tip: { head, branch: base.branch }, base };
		}
		if (opts.fetch === false) {
			const path = mirrorPathFor(src.source);
			if (existsSync(join(path, "HEAD")))
				return {
					repo: path,
					tip: await this.headOf(path, src.defaultBranch, true),
				};
			if (opts.onMissing) return opts.onMissing();
		}
		const repo = await abortable(this.ensureMirror(src), signal);
		return { repo, tip: await this.headOf(repo, src.defaultBranch, true) };
	}

	/** Runs that start together share a folder's fetch, and linked worktrees take turns: two at once fail on the ref locks. */
	private folderBase(folder: string): Promise<BaseCommit> {
		const pending = this.folderBases.get(folder);
		if (pending) return pending;
		const op = refsDirOf(folder)
			.then((refs) => {
				const turn = (this.refsTail.get(refs) ?? Promise.resolve())
					.catch(() => undefined)
					.then(() => worktreeBase(folder, { fetch: true }))
					.finally(() => {
						if (this.refsTail.get(refs) === turn) this.refsTail.delete(refs);
					});
				this.refsTail.set(refs, turn);
				return turn;
			})
			.finally(() => this.folderBases.delete(folder));
		this.folderBases.set(folder, op);
		return op;
	}

	/**
	 * Bare mirror under the app-data dir: cloned on first sight, fetched afterwards. Concurrent
	 * calls with the same credential share one operation; another credential gets its own fetch,
	 * queued behind the path's last one so two never clone or lock refs at once.
	 */
	private ensureMirror(src: RepoSource): Promise<string> {
		const path = mirrorPathFor(src.source);
		const key = `${path}\0${(src.credential ?? MACHINE_CREDENTIAL).key}`;
		const pending = this.inFlight.get(key);
		if (pending) return pending;
		const prev = this.pathTail.get(path) ?? Promise.resolve();
		const op: Promise<string> = prev
			.catch(() => undefined)
			.then(() => this.syncMirror(src, path))
			.finally(() => {
				this.inFlight.delete(key);
				if (this.pathTail.get(path) === op) this.pathTail.delete(path);
			});
		this.inFlight.set(key, op);
		this.pathTail.set(path, op);
		return op;
	}

	private async syncMirror(src: RepoSource, path: string): Promise<string> {
		const input = (src.credential ?? MACHINE_CREDENTIAL).envInput(src.source);
		try {
			let tips: string[];
			const refresh = existsSync(join(path, "HEAD"));
			if (!refresh) {
				mkdirSync(join(path, ".."), { recursive: true });
				await spawnGit(
					["clone", "--mirror", "--quiet", "--", src.source, path],
					{
						...outsideRepository(await remoteGitEnv(input)),
						timeoutMs: GIT_TIMEOUT_MS,
					},
				);
			}
			// A mirror's default fetch updates and prunes refs/heads, including branches
			// created by other threads. Keep upstream branches in Git's tracking namespace.
			await this.git(
				[
					"config",
					"--replace-all",
					"remote.origin.fetch",
					"+refs/heads/*:refs/remotes/origin/*",
				],
				path,
			);
			await this.git(
				["config", "--add", "remote.origin.fetch", "+refs/tags/*:refs/tags/*"],
				path,
			);
			if (refresh) {
				if (input.source === "connection")
					await fetchMirror(path, src.source, await remoteGitEnv(input));
				else
					await spawnGit(["fetch", "--prune", "--quiet", "origin"], {
						cwd: path,
						env: await remoteGitEnv(input),
						timeoutMs: GIT_TIMEOUT_MS,
					});
				await writeFile(join(path, "prismalens-tracking"), "1");
				const fetched = await readFile(join(path, "FETCH_HEAD"), "utf8");
				tips = fetched
					.split(/\r?\n/)
					.map((line) => line.split("\t", 1)[0] ?? "");
			} else {
				const refs = await this.git(
					["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads"],
					path,
				);
				await writeFile(join(path, MIRROR_CLONED), refs.stdout);
				tips = refs.stdout
					.split(/\r?\n/)
					.map((line) => line.split(" ", 1)[0] ?? "");
			}
			// Run worktrees share this repo and its remote: a push from one, which on a mirror pushes
			// every ref, fails here instead (#676, #925). The mirror itself only ever fetches.
			await this.git(
				[
					"config",
					"remote.origin.pushurl",
					["github.com", "gitlab.com"].includes(urlHost(src.source) ?? "")
						? "never-push-use-pl-pr-create://prismalens/pl_pr_create"
						: "never-push://prismalens",
				],
				path,
			);
			const target = join(path, MIRROR_TIPS);
			const temp = `${target}.${randomUUID()}`;
			await writeFile(temp, [...new Set(tips.filter(Boolean))].join("\n"), {
				flag: "wx",
			});
			await rename(temp, target);
		} catch (err) {
			const failure = remoteFailure(err, src);
			if (failure instanceof GitFailure && failure.stderr)
				this.logger.warn(`git ${repoLabel(src.source)}: ${failure.code}`);
			throw failure;
		}
		return path;
	}

	private async headOf(
		cwd: string,
		preferBranch?: string | null,
		mirror = false,
	): Promise<SourceCheck> {
		const ref = preferBranch?.trim() || "HEAD";
		let branch: string | null = null;
		let at = ref;
		try {
			const { stdout } = await this.git(
				["symbolic-ref", ref === "HEAD" ? "HEAD" : `refs/heads/${ref}`],
				cwd,
			);
			const full = stdout.trim();
			branch = full.replace(/^refs\/heads\//, "") || null;
			// The commit comes from the exact ref just read: a checkout between the calls can't pair them wrong.
			if (ref === "HEAD" && full) at = full;
		} catch {
			branch = ref === "HEAD" ? null : ref;
		}
		if (mirror && branch) {
			const tracking = "refs/remotes/origin/" + branch;
			// A cached mirror created before remote tracking refs still has only local heads.
			if (await this.hasCommit(cwd, tracking)) at = tracking;
			else if (existsSync(join(cwd, "prismalens-tracking")))
				throw new Error("The upstream branch " + branch + " no longer exists.");
		}
		const { stdout: head } = await this.git(["rev-parse", at], cwd);
		return { branch, head: head.trim() };
	}

	/** A local git call: no remote, so no credential. */
	/** False only when git confirms `at` names no commit in `repo` (exit 1); any other failure throws. */
	private async hasCommit(
		repo: string,
		at: string,
		signal?: AbortSignal,
	): Promise<boolean> {
		try {
			await spawnGit(
				[
					"rev-parse",
					"--verify",
					"--quiet",
					"--end-of-options",
					`${at}^{commit}`,
				],
				{
					cwd: repo,
					signal,
					env: gitEnv({ source: "machine" }),
					timeoutMs: GIT_TIMEOUT_MS,
				},
			);
			return true;
		} catch (err) {
			if (err instanceof GitSpawnError && err.exitCode === 1) return false;
			throw err;
		}
	}

	private async git(
		args: string[],
		cwd?: string,
		signal?: AbortSignal,
	): Promise<{ stdout: string; stderr: string }> {
		try {
			return await spawnGit(args, {
				cwd,
				signal,
				env: gitEnv({ source: "machine" }),
				timeoutMs: GIT_TIMEOUT_MS,
			});
		} catch (err) {
			if (signal?.aborted) throw signal.reason;
			throw err instanceof Error ? new Error(err.message) : err;
		}
	}
}

/** Stop waiting on `op` when `signal` aborts, without cancelling `op` for anyone else. */
function abortable<T>(op: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return op;
	return new Promise<T>((resolvePromise, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		op.then(resolvePromise, reject).finally(() =>
			signal.removeEventListener("abort", onAbort),
		);
	});
}
