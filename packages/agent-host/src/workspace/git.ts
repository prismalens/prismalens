// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { AgentHostError } from "../errors.js";
import { notOnPath, pathOf, programOnPath } from "../path-lookup.js";
import { killProcessTreeAndWait } from "../process.js";

const run = promisify(execFile);

/** A remote that accepts the connection and then stalls must not hang a run. */
export const GIT_TIMEOUT_MS = 10 * 60_000;

/** `git rev-parse --local-env-vars` plus the trace and config overrides a parent could leak in (#673). */
const STRIP_EXACT = new Set([
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
	"GIT_NAMESPACE",
	"GIT_CURL_VERBOSE",
	"GIT_ASKPASS",
	"SSH_ASKPASS",
	"LANGUAGE",
]);
const STRIP_PREFIX = ["GIT_TRACE", "GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"];

/** An HTTP auth header scoped to one origin, used only on the fetch's own process env. */
export interface FetchCredential {
	/** e.g. `Authorization: Basic …`. */
	header: string;
	/** `https://host[:port]` the header is sent to. */
	scope: string;
}

/**
 * The one filter every git child's env goes through, in agent-host and the API (#1020):
 * repo-local, trace and config-override variables are dropped whatever their case, since
 * Windows reads `git_dir` as GIT_DIR, and so is any git name not written in upper case.
 */
export function gitChildEnv(
	parent: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(parent)) {
		const name = key.toUpperCase();
		if (value === undefined || STRIP_EXACT.has(name)) continue;
		if (STRIP_PREFIX.some((p) => name.startsWith(p))) continue;
		if (name.startsWith("GIT_") && name !== key) continue;
		env[key] = value;
	}
	return env;
}

/** The env of a git child: no prompt, English messages, and the credential only when one is passed. */
export function gitEnv(
	parent: Readonly<Record<string, string | undefined>>,
	credential?: FetchCredential,
): Record<string, string> {
	const env = gitChildEnv(parent);
	Object.assign(env, {
		GIT_TERMINAL_PROMPT: "0",
		// Set but empty: git sees an askpass and runs nothing.
		GIT_ASKPASS: "",
		SSH_ASKPASS_REQUIRE: "never",
		GCM_INTERACTIVE: "never",
		GIT_TRACE_REDACT: "1",
		LC_ALL: "C",
	});
	if (credential) {
		const pairs: [string, string][] = [
			["credential.helper", ""],
			["http.extraheader", ""],
			[
				`http.${credential.scope.replace(/\/+$/, "")}/.extraheader`,
				credential.header,
			],
		];
		env.GIT_CONFIG_COUNT = String(pairs.length);
		pairs.forEach(([key, value], i) => {
			env[`GIT_CONFIG_KEY_${i}`] = key;
			env[`GIT_CONFIG_VALUE_${i}`] = value;
		});
	}
	return env;
}

export interface GitOptions {
	cwd: string;
	env: Record<string, string>;
	signal?: AbortSignal;
	timeoutMs?: number;
	/** Sent on stdin, for a list too long for Windows' command line. */
	input?: string;
	/** How much output git may give; 16 MiB when absent. */
	maxBuffer?: number;
}

/** An agent can write `core.fsmonitor` into a worktree's config; git would run it on our next status. */
export const NO_FSMONITOR = ["-c", "core.fsmonitor="] as const;

/**
 * Node's `signal` kills only the `git.exe` launcher on Windows; its real git keeps writing, so an abort
 * kills the tree. It rejects once git and the tree have exited, not at `close`: a helper that inherited
 * git's pipes must not hold the caller (#937), but a dying git must not hold the directory cleanup removes.
 */
function runGit(args: string[], opts: GitOptions): Promise<{ stdout: string }> {
	return new Promise((resolve, reject) => {
		const git = programOnPath("git", pathOf(opts.env));
		if (!git) {
			reject(notOnPath("git"));
			return;
		}
		let settled = false;
		let cancelled = false;
		const finish = (done: () => void) => {
			if (settled) return;
			settled = true;
			opts.signal?.removeEventListener("abort", stop);
			done();
		};
		const stop = () => {
			if (cancelled) return;
			cancelled = true;
			void killProcessTreeAndWait(child).then(() =>
				finish(() =>
					reject(
						Object.assign(new Error("git was cancelled"), {
							stderr: "",
							stdout: "",
						}),
					),
				),
			);
		};
		const child = execFile(
			git,
			args,
			{
				cwd: opts.cwd,
				env: opts.env,
				timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS,
				maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
				windowsHide: true,
			},
			(err, stdout, stderr) =>
				cancelled ||
				finish(() =>
					err
						? reject(Object.assign(err, { stdout, stderr }))
						: resolve({ stdout }),
				),
		);
		if (opts.input !== undefined) {
			// Git may exit before it has read it all; its exit code tells what went wrong.
			child.stdin?.on("error", () => {});
			child.stdin?.end(opts.input);
		}
		if (opts.signal?.aborted) stop();
		else opts.signal?.addEventListener("abort", stop, { once: true });
	});
}

export async function git(args: string[], opts: GitOptions): Promise<string> {
	try {
		const { stdout } = await runGit([...NO_FSMONITOR, ...args], opts);
		return stdout;
	} catch (err) {
		const e = err as Error & { stderr?: string };
		const detail = (e.stderr ?? "").trim() || e.message;
		throw new AgentHostError("git-failed", `git ${args[0] ?? ""}: ${detail}`);
	}
}

/** The lines `git` prints, empty ones left out. */
export const lines = async (args: string[], opts: GitOptions) =>
	(await git(args, opts)).split(/\r?\n/).filter(Boolean);

/** False only when git confirms `commit` names no commit in `repo` (exit 1); any other failure throws. */
export async function hasCommit(
	repo: string,
	commit: string,
	opts: Omit<GitOptions, "cwd">,
): Promise<boolean> {
	const git = programOnPath("git", pathOf(opts.env));
	if (!git) throw new AgentHostError("git-failed", notOnPath("git").message);
	try {
		await run(
			git,
			[
				...NO_FSMONITOR,
				"rev-parse",
				"--verify",
				"--quiet",
				"--end-of-options",
				`${commit}^{commit}`,
			],
			{
				cwd: repo,
				env: opts.env,
				timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS,
				windowsHide: true,
				...(opts.signal ? { signal: opts.signal } : {}),
			},
		);
		return true;
	} catch (err) {
		const e = err as Error & { code?: unknown; stderr?: string };
		if (e.code === 1) return false;
		const detail = (e.stderr ?? "").trim() || e.message;
		throw new AgentHostError("git-failed", `git rev-parse: ${detail}`);
	}
}

/** True when `git` exits 0; for probes such as `cat-file -e`. */
export async function gitOk(
	args: string[],
	opts: GitOptions,
): Promise<boolean> {
	try {
		await git(args, opts);
		return true;
	} catch {
		return false;
	}
}

/**
 * `name`, or its dash form when a branch already holds one of its folders: Git cannot make
 * `pl/x` beside a branch named `pl`. The user's branch is left as it is.
 */
export async function unblockedBranch(
	name: string,
	has: (ref: string) => Promise<boolean>,
): Promise<string> {
	const parts = name.split("/");
	for (let i = 1; i < parts.length; i++)
		if (await has(`refs/heads/${parts.slice(0, i).join("/")}`))
			return parts.join("-");
	return name;
}

/** The admin dir a linked worktree's `.git` file points at, or null. */
export function linkedGitDir(dir: string): string | null {
	try {
		const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(dir, ".git"), "utf8"));
		return m?.[1] ? resolve(dir, m[1].trim()) : null;
	} catch {
		return null;
	}
}

const BRANCH_REF = /^(?:ref:\s*)?refs\/heads\/(.+?)\s*$/;

/** A read on a drive that stopped answering can stay open for good, and a turn's end waits on it. */
export const BRANCH_READ_MS = 3_000;

/**
 * The branch a checkout's top folder is on, read from git's files: null on none, undefined when no
 * checkout answers in time. A stopped rebase detaches HEAD and keeps the branch's name apart.
 */
export async function branchAt(
	dir: string,
): Promise<string | null | undefined> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			readBranch(dir),
			new Promise<undefined>((done) => {
				timer = setTimeout(() => done(undefined), BRANCH_READ_MS);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function readBranch(dir: string): Promise<string | null | undefined> {
	const dot = join(dir, ".git");
	const read = (path: string) => readFile(path, "utf8").catch(() => null);
	const link = await read(dot);
	const admin = link && /^gitdir:\s*(.+)$/m.exec(link)?.[1]?.trim();
	if (link && !admin) return undefined;
	const gitDir = admin ? resolve(dir, admin) : dot;
	const head = await read(join(gitDir, "HEAD"));
	if (head === null) return undefined;
	for (const text of [
		head,
		await read(join(gitDir, "rebase-merge", "head-name")),
		await read(join(gitDir, "rebase-apply", "head-name")),
	]) {
		const branch = text && BRANCH_REF.exec(text)?.[1];
		if (branch) return branch;
	}
	return null;
}

export function commonDirOf(admin: string): string | null {
	try {
		return resolve(
			admin,
			readFileSync(join(admin, "commondir"), "utf8").trim(),
		);
	} catch {
		return null;
	}
}

/** The git dir of the repo holding `dir` (a bare one is its own), or null outside any. */
function gitDirAbove(dir: string): string | null {
	for (let at = dir; ; at = dirname(at)) {
		const dotGit = join(at, ".git");
		if (existsSync(dotGit)) {
			if (lstatSync(dotGit).isDirectory()) return dotGit;
			const admin = linkedGitDir(at);
			return admin ? (commonDirOf(admin) ?? admin) : at;
		}
		if (existsSync(join(at, "HEAD")) && existsSync(join(at, "objects")))
			return at;
		if (dirname(at) === at) return null;
	}
}

/**
 * The admin dir (`.git`) a repository folder, a folder inside it, a linked worktree or a bare
 * mirror shares: git run from a subfolder rewrites the same `.git/worktrees` as from the top.
 */
export function adminKey(path: string): string {
	const p = resolve(path);
	const key = gitDirAbove(p) ?? p;
	try {
		// `.native` expands a Windows 8.3 name (RUNNER~1), so one repo has one key however its path is spelled.
		return realpathSync.native(key);
	} catch {
		return key;
	}
}
