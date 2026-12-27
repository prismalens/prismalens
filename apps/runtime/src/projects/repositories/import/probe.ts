// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Candidate reads after classification (#1239 (b) 2-4): a walk one component at a time that
 * classifies each link target before opening it, then git read from files, never by spawning git.
 */
import type { Stats } from "node:fs";
import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import type { posix } from "node:path";

export type PlatformPath = typeof posix;

import {
	shownRepoUrl,
	UNSHOWN_REPO,
} from "../../../agents/harness/git-credential.js";
import * as clock from "../../../host/clock.js";
import { classifyPath, type LocalContext } from "./classify.js";
import { gated, type OpGate, TIMED_OUT } from "./gate.js";

export const PROBE_MS = 500;
const MAX_LINKS = 40;
const CONFIG_MAX = 256 * 1024;

/** The file reads a probe makes; a test swaps them for spies. */
export interface ProbeIo {
	lstat(p: string): Promise<Stats>;
	readlink(p: string): Promise<string>;
	readFile(p: string): Promise<Buffer>;
	realpath(p: string): Promise<string>;
}

export const nodeProbeIo: ProbeIo = {
	lstat: (p) => lstat(p),
	readlink: (p) => readlink(p),
	readFile: (p) => readFile(p),
	realpath: (p) => realpath(p),
};

export type Dropped = "other-drive" | "timeout" | "gone" | "excluded";

export class ProbeDrop extends Error {
	constructor(readonly why: Dropped) {
		super(why);
	}
}

export interface ProbeEnv {
	ctx: LocalContext;
	gate: OpGate;
	io: ProbeIo;
	/** Sees every operation until it settles, so a later scan waits for the leftovers. */
	track: (settled: Promise<unknown>) => void;
	/** Each probe also stops here (epoch ms): the scan's own deadline. */
	deadline: number;
	/** Canonical folders never offered: home, roots, temp, the data folder, the agents' roots. */
	excluded: (p: string) => boolean;
	pathApi: PlatformPath;
	/** Reads already made in this scan or commit, by kind and path. */
	memo: Map<string, Promise<unknown>>;
}

/** One gated read per key and scan: candidates share most of their parent folders. */
function op<T>(env: ProbeEnv, key: string, fn: () => Promise<T>): Promise<T> {
	const had = env.memo.get(key);
	if (had) return had as Promise<T>;
	const run = (async () => {
		const ms = Math.min(PROBE_MS, env.deadline - clock.now());
		if (ms <= 0) throw new ProbeDrop("timeout");
		const got = await gated(env.gate, ms, fn, env.track);
		if (got === TIMED_OUT) throw new ProbeDrop("timeout");
		return got;
	})();
	run.catch(() => {});
	env.memo.set(key, run);
	return run;
}

const isMissing = (err: unknown) =>
	!!err &&
	typeof err === "object" &&
	"code" in err &&
	(err.code === "ENOENT" || err.code === "ENOTDIR");

/** Classifies `p`; throws `ProbeDrop("other-drive")` when it is not local. */
function local(env: ProbeEnv, p: string): string {
	const got = classifyPath(p, env.ctx);
	if (!got.local) throw new ProbeDrop("other-drive");
	return got.path;
}

/**
 * Walks `p` one component at a time with lstat and readlink, at most 40 links, classifying
 * each link target before it is opened; then the disk's own name for the folder.
 */
export async function walkLocal(
	env: ProbeEnv,
	p: string,
	want: "dir" | "file" | "any" = "dir",
): Promise<string> {
	const P = env.pathApi;
	let rest = P.resolve(local(env, p));
	let links = 0;
	for (;;) {
		const root = P.parse(rest).root;
		const parts = rest.slice(root.length).split(P.sep).filter(Boolean);
		let cur = root;
		let restarted = false;
		for (let i = 0; i < parts.length; i++) {
			const next = P.join(cur, parts[i] as string);
			let st: Stats;
			try {
				st = await op(env, `lstat:${next}`, () => env.io.lstat(next));
			} catch (err) {
				if (isMissing(err)) throw new ProbeDrop("gone");
				throw err instanceof ProbeDrop ? err : new ProbeDrop("gone");
			}
			if (st.isSymbolicLink()) {
				if (++links > MAX_LINKS) throw new ProbeDrop("gone");
				const target = await op(env, `readlink:${next}`, () =>
					env.io.readlink(next),
				);
				const resolved = P.resolve(P.dirname(next), target);
				// The whole joined path, so a mount below the link's target is classified before it is read.
				rest = local(env, P.join(resolved, ...parts.slice(i + 1)));
				restarted = true;
				break;
			}
			if (i < parts.length - 1 && !st.isDirectory())
				throw new ProbeDrop("gone");
			if (i === parts.length - 1) {
				if (want === "dir" && !st.isDirectory()) throw new ProbeDrop("gone");
				if (want === "file" && !st.isFile()) throw new ProbeDrop("gone");
			}
			cur = next;
		}
		if (restarted) continue;
		// Every part is a plain folder now, so this only restores the disk's name and case.
		const real = await op(env, `realpath:${cur}`, () =>
			env.io.realpath(cur),
		).catch((err) => {
			throw err instanceof ProbeDrop ? err : new ProbeDrop("gone");
		});
		return local(env, real);
	}
}

export interface GitFacts {
	path: string;
	/** The returned path is itself a linked checkout, with no main checkout to suggest. */
	linkedWorktree?: true;
	plain: boolean;
	remote: string | null;
}

/** Reads a file under `p` after classifying and walking it; null when missing. */
async function readSmall(env: ProbeEnv, p: string): Promise<string | null> {
	let walked: string;
	try {
		walked = await walkLocal(env, p, "file");
	} catch (err) {
		if (err instanceof ProbeDrop && err.why === "gone") return null;
		throw err;
	}
	const buf = await op(env, `read:${walked}`, () => env.io.readFile(walked));
	return buf.subarray(0, CONFIG_MAX).toString("utf8");
}

/** What is at `p`: a folder, a file or nothing; a link is walked first. */
async function kindAt(
	env: ProbeEnv,
	p: string,
): Promise<"dir" | "file" | null> {
	let st: Stats;
	try {
		st = await op(env, `lstat:${p}`, () => env.io.lstat(p));
	} catch (err) {
		if (err instanceof ProbeDrop) throw err;
		return null;
	}
	if (st.isDirectory()) return "dir";
	if (st.isFile()) return "file";
	if (st.isSymbolicLink()) {
		try {
			const real = await walkLocal(env, p, "any");
			const again = await op(env, `lstat:${real}`, () => env.io.lstat(real));
			return again.isDirectory() ? "dir" : again.isFile() ? "file" : null;
		} catch (err) {
			if (err instanceof ProbeDrop && err.why === "gone") return null;
			throw err;
		}
	}
	return null;
}

/**
 * The candidate a walked folder stands for: up to the nearest `.git`, a linked worktree
 * collapsed to its main checkout only when git would treat that checkout as its home.
 */
export async function gitFacts(env: ProbeEnv, dir: string): Promise<GitFacts> {
	const P = env.pathApi;
	let cur = dir;
	for (;;) {
		// A `.git` in home or at a root is a dotfiles repo, not a project boundary.
		const boundary = env.excluded(cur);
		const dotGit = P.join(cur, ".git");
		const kind = boundary ? null : await kindAt(env, dotGit);
		if (kind) return fromGit(env, cur, dotGit, kind);
		const up = P.dirname(cur);
		if (up === cur || atMountRoot(env, cur))
			return { path: dir, plain: true, remote: null };
		cur = up;
	}
}

function atMountRoot(env: ProbeEnv, p: string): boolean {
	return !!env.ctx.mounts?.some((m) => m.mountPoint === p && p !== "/");
}

async function fromGit(
	env: ProbeEnv,
	top: string,
	dotGit: string,
	kind: "dir" | "file",
): Promise<GitFacts> {
	const P = env.pathApi;
	let gitDir = await walkLocal(env, dotGit, "dir").catch(() => null);
	if (kind === "file") {
		const text = await readSmall(env, dotGit);
		const named = /^gitdir:\s*(.+?)\s*$/m.exec(text ?? "")?.[1];
		if (!named) return { path: top, plain: true, remote: null };
		gitDir = await walkLocal(env, P.resolve(top, named), "dir");
	}
	if (!gitDir) return { path: top, plain: true, remote: null };
	const commonText = await readSmall(env, P.join(gitDir, "commondir"));
	const common = commonText?.trim()
		? await walkLocal(env, P.resolve(gitDir, commonText.trim()), "dir")
		: gitDir;
	const config = parseGitConfig(
		(await readSmall(env, P.join(common, "config"))) ?? "",
	);
	const remote = remoteOf(config);
	// Submodules and separate git dirs also use a gitfile, but have no distinct commondir.
	if (common === gitDir) return { path: top, plain: false, remote };
	// git's own rule for a worktree's home: a common dir named `.git` that is its parent's `.git`.
	if (P.basename(common) === ".git" && !config.worktree && !config.bare) {
		const main = P.dirname(common);
		const mainGit = await walkLocal(env, P.join(main, ".git"), "dir").catch(
			() => null,
		);
		if (mainGit === common) return { path: main, plain: false, remote };
	}
	return { path: top, plain: false, remote, linkedWorktree: true };
}

interface GitConfig {
	remotes: { name: string; url: string }[];
	worktree: boolean;
	bare: boolean;
}

/** git-config(1)'s true forms: `true`, `yes`, `on`, `1`, or the key alone. */
const truthy = (v: string | undefined) =>
	v === undefined || /^(true|yes|on|1)$/i.test(v.trim());

/** The parts of a git config the scan needs; `include` and `includeIf` are ignored. */
export function parseGitConfig(text: string): GitConfig {
	const out: GitConfig = { remotes: [], worktree: false, bare: false };
	let section = "";
	let sub: string | null = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/(^|\s)[#;].*$/, "").trim();
		if (!line) continue;
		const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]$/.exec(
			line,
		);
		if (head) {
			section = (head[1] ?? "").toLowerCase();
			sub = head[2] !== undefined ? head[2].replace(/\\(.)/g, "$1") : null;
			continue;
		}
		const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
		if (!kv) continue;
		const key = (kv[1] ?? "").toLowerCase();
		const value = kv[2]?.replace(/^"(.*)"$/, "$1");
		if (section === "core" && sub === null) {
			if (key === "worktree" && value) out.worktree = true;
			if (key === "bare") out.bare = truthy(value);
		}
		if (section === "remote" && sub !== null && key === "url" && value) {
			if (!out.remotes.some((r) => r.name === sub))
				out.remotes.push({ name: sub, url: value });
		}
	}
	return out;
}

/** `origin`, else the first remote, with any secret refused by `shownRepoUrl`. */
export function remoteOf(config: GitConfig): string | null {
	const pick =
		config.remotes.find((r) => r.name === "origin") ?? config.remotes[0];
	if (!pick) return null;
	const shown = shownRepoUrl("url", pick.url);
	return shown === UNSHOWN_REPO ? null : shown;
}
