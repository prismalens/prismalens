// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import {
	pathOf,
	programOnPath,
	windowsProgram,
} from "@prismalens/agent-host/path-lookup";
import * as clock from "../../host/clock.js";
import { homeTree } from "../../host/config/index.js";
import { signalProcess } from "../../threads/dispatch/process-signals.js";
import { type GitSignIn, gitEnv, type TokenEnv } from "./git-env.js";
import { scrubGitStderr } from "./git-failure.js";

const MAX_OUTPUT = 16 * 1024 * 1024;

export const GIT_PROBE_TIMEOUT_MS = 5_000;
export const GIT_LS_REMOTE_TIMEOUT_MS = 30_000;
/** A remote that accepts the connection and then stalls must not hang a save or a run. */
export const GIT_TIMEOUT_MS = 10 * 60_000;

export interface SpawnGitOptions {
	env: Record<string, string>;
	cwd?: string;
	timeoutMs: number;
	signal?: AbortSignal;
	/** Written to stdin, which is otherwise closed. */
	input?: string;
	/** Read stdout line by line instead of collecting it; the result's stdout is then "". */
	onStdoutLine?: (line: string) => void;
	/** Keep stdout as bytes in `bytes`, undecoded; `stdout` is then "". */
	raw?: boolean;
}

export interface GitOutput {
	stdout: string;
	stderr: string;
	/** Set only with `raw`. */
	bytes?: Buffer;
}

/** A git child that failed. `message` is fixed text; `stderr` is scrubbed and capped, for classification only, never shown (#848). */
export class GitSpawnError extends Error {
	constructor(
		message: string,
		readonly exitCode: number | null,
		readonly stderr: string,
		readonly timedOut: boolean,
	) {
		super(message);
		this.name = "GitSpawnError";
	}
}

/** No `git` on the PATH this process runs with; said plainly instead of `spawn git ENOENT` (#1024). */
export class GitMissingError extends GitSpawnError {
	constructor() {
		super(
			"Git isn't installed, or isn't on the PATH PrismaLens runs with. Install git, then run `pl doctor` to check.",
			null,
			"",
			false,
		);
		this.name = "GitMissingError";
	}
}

/**
 * git as the leader of its own session, so a helper or ssh has no tty to prompt on,
 * and a timeout kills the whole group: a helper git started outlives a kill of git alone (#673).
 */
export function spawnGit(
	args: string[],
	opts: SpawnGitOptions,
): Promise<GitOutput> {
	opts.signal?.throwIfAborted();
	const group = process.platform !== "win32";
	// git by its full path from PATH; a bare name would also run a git in the folder it works in.
	const git =
		programOnPath("git", pathOf(opts.env)) ??
		(opts.cwd && !existsSync(opts.cwd) ? "git" : null);
	if (!git) return Promise.reject(new GitMissingError());
	const child = spawn(git, args, {
		windowsHide: true,
		cwd: opts.cwd,
		env: opts.env,
		detached: group,
		stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
	});
	const kill = () => {
		try {
			// #937: taskkill /T /F terminates git's child processes so pipes close on timeout.
			if (process.platform === "win32" && child.pid) {
				// Once git has exited its pid may be reused; taskkill /T would hit a stranger.
				if (child.exitCode !== null || child.signalCode !== null) return;
				// In the background: a synchronous taskkill held the API's event loop for seconds.
				const killer = spawn(
					windowsProgram("System32", "taskkill.exe"),
					["/pid", String(child.pid), "/T", "/F"],
					{ stdio: "ignore", windowsHide: true },
				);
				const fallback = () => child.kill("SIGKILL");
				killer.once("error", fallback);
				killer.once("exit", (code) => code !== 0 && fallback());
			} else if (group && child.pid) {
				signalProcess(-child.pid, "SIGKILL");
			} else {
				child.kill("SIGKILL");
			}
		} catch {
			child.kill("SIGKILL");
		}
	};
	return new Promise<GitOutput>((resolve, reject) => {
		let stdout = "";
		let stderr = "";
		let size = 0;
		let partial = "";
		const chunks: Buffer[] = [];
		let failure: Error | null = null;
		const fail = (err: Error) => {
			failure ??= err;
			kill();
		};
		const grow = (n: number) => {
			size += n;
			if (size > MAX_OUTPUT)
				fail(new GitSpawnError("git output exceeded 16 MiB", null, "", false));
		};
		if (!opts.raw) child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string | Buffer) => {
			grow(chunk.length);
			if (typeof chunk !== "string") {
				chunks.push(chunk);
				return;
			}
			if (!opts.onStdoutLine) {
				stdout += chunk;
				return;
			}
			const lines = (partial + chunk).split("\n");
			partial = lines.pop() ?? "";
			for (const line of lines) opts.onStdoutLine(line);
		});
		child.stderr?.on("data", (chunk: string) => {
			grow(chunk.length);
			stderr += chunk;
		});
		const timer = clock.setTimeout(
			() =>
				fail(
					new GitSpawnError(`git ${args[0] ?? ""} timed out`, null, "", true),
				),
			opts.timeoutMs,
		);
		const onAbort = () => fail(opts.signal?.reason as Error);
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		const done = () => {
			clock.clearTimeout(timer);
			opts.signal?.removeEventListener("abort", onAbort);
		};
		child.on("error", (err) => {
			done();
			// A missing cwd is ENOENT too; only an existing one means git itself is missing.
			const missing =
				(err as NodeJS.ErrnoException).code === "ENOENT" &&
				(!opts.cwd || existsSync(opts.cwd));
			reject(failure ?? (missing ? new GitMissingError() : err));
		});
		child.on("close", (code) => {
			done();
			if (partial && opts.onStdoutLine) opts.onStdoutLine(partial);
			if (failure) return reject(failure);
			if (code === 0)
				return resolve(
					opts.raw
						? { stdout, stderr, bytes: Buffer.concat(chunks) }
						: { stdout, stderr },
				);
			reject(
				new GitSpawnError(
					`git ${args[0] ?? ""} failed (exit ${code})`,
					code,
					scrubGitStderr(stderr),
					false,
				),
			);
		});
		if (opts.input !== undefined) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(opts.input);
		}
	});
}

let sshConfig: {
	at: number;
	home: string | undefined;
	value: Promise<string | null>;
} | null = null;

function readSshCommand(cwd?: string): Promise<string | null> {
	const env = gitEnv({ source: "machine", coreSshCommand: null });
	return spawnGit(["config", "--get", "core.sshCommand"], {
		...(cwd ? { cwd, env } : outsideRepository(env)),
		timeoutMs: GIT_PROBE_TIMEOUT_MS,
	}).then(
		(r) => r.stdout.trim() || null,
		() => null,
	);
}

/**
 * `core.sshCommand`, which `GIT_SSH_COMMAND` would otherwise override. A repo's own value and its
 * `includeIf` rules apply only when read from that repo; without one, read at most every 30 s.
 */
function coreSshCommand(cwd?: string): Promise<string | null> {
	if (process.env.GIT_SSH || process.env.GIT_SSH_COMMAND)
		return Promise.resolve(null);
	if (cwd) return readSshCommand(cwd);
	const home = process.env.HOME;
	if (
		sshConfig &&
		sshConfig.home === home &&
		clock.now() - sshConfig.at < 30_000
	)
		return sshConfig.value;
	const value = readSshCommand();
	sshConfig = { at: clock.now(), home, value };
	return value;
}

/**
 * Where a git call that belongs to no repository runs: `H/tmp`, with discovery stopped at `H`,
 * so a home inside a checkout never reads that checkout's config, helpers or includeIf rules.
 */
export function outsideRepository(env: Record<string, string> | TokenEnv): {
	cwd: string;
	env: Record<string, string>;
} {
	const cwd = homeTree.tmp();
	return {
		cwd,
		env: {
			...(env as Record<string, string>),
			GIT_CEILING_DIRECTORIES: dirname(cwd),
		},
	};
}

/** A read of the user's git config, outside any repository so a checkout's own config cannot steer it. */
export function gitConfigRead(args: string[]): Promise<GitOutput> {
	return spawnGit(args, {
		...outsideRepository(gitEnv({ source: "machine", coreSshCommand: null })),
		timeoutMs: GIT_PROBE_TIMEOUT_MS,
	});
}

/** The URL git will contact: `ls-remote --get-url` expands `url.<base>.insteadOf` without contacting the remote. */
export async function effectiveGitUrl(url: string): Promise<string> {
	try {
		const { stdout } = await gitConfigRead([
			"ls-remote",
			"--get-url",
			"--",
			url,
		]);
		return stdout.trim() || url;
	} catch {
		return url;
	}
}

/**
 * `gitEnv` for a call that may reach a remote over ssh. `cwd` is the user's repo the call is for;
 * a saved token never goes over ssh, so its env takes no command from a repo.
 */
export async function remoteGitEnv(
	input: { source: "machine" | "none" },
	cwd?: string,
): Promise<Record<string, string>>;
export async function remoteGitEnv(
	input: GitSignIn,
	cwd?: string,
): Promise<TokenEnv>;
export async function remoteGitEnv(
	input: GitSignIn,
	cwd?: string,
): Promise<Record<string, string> | TokenEnv> {
	return gitEnv({
		...input,
		coreSshCommand: await coreSshCommand(
			input.source === "connection" ? undefined : cwd,
		),
	});
}
