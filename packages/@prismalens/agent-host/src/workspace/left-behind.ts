// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Commits a worktree stood on and left, read from its HEAD's reflog: deleting the worktree
 * deletes that log, the last thing that names them.
 */
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type GitOptions, git, gitOk } from "./git.js";

interface Stand {
	sha: string;
	parents: string[];
	how: string;
}

/** `rebase (pick): x` gives `pick`. A pull's own arguments sit before the step. */
const rebaseStep = (how: string) =>
	/^(?:rebase|pull)\b[^:]*\(([a-z ]+)\):/.exec(how)?.[1];

async function standsOf(opts: GitOptions): Promise<Stand[]> {
	const out = await git(
		[
			"log",
			"--walk-reflogs",
			"--no-show-signature",
			"--format=%H%x09%P%x09%gs",
			"HEAD",
			"--",
		],
		opts,
	);
	return out
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => {
			const [sha = "", parents = "", ...how] = line.split("\t");
			return { sha, parents: parents.split(" "), how: how.join("\t") };
		})
		.reverse();
}

/**
 * The same for a reftable repository, which has no log file: `--reflog` names both sides of an entry
 * but not where it sits, so a commit found this way counts even if it was amended.
 */
async function withNamed(stands: Stand[], opts: GitOptions): Promise<Stand[]> {
	const named = await git(
		["rev-list", "--no-walk", "--single-worktree", "--reflog"],
		opts,
	);
	const walked = await git(
		["log", "--walk-reflogs", "--all", "--no-show-signature", "--format=%H"],
		opts,
	);
	const seen = new Set(walked.split(/\r?\n/));
	const expired = named.split(/\r?\n/).filter((sha) => sha && !seen.has(sha));
	return [
		...[...expired, (stands[0] as Stand).sha].map((sha) => ({
			sha,
			parents: [],
			how: "",
		})),
		...stands,
	];
}

/**
 * `stands`, plus the commits that only an entry's old side still names: an entry expires on its
 * own, and git keeps a commit for either side. Null when the log can't be matched to `stands`.
 */
async function withExpired(
	stands: Stand[],
	opts: GitOptions,
): Promise<Stand[] | null> {
	const path = await git(["rev-parse", "--git-path", "logs/HEAD"], opts);
	const log = await readFile(resolve(opts.cwd, path.trim()), "utf8").catch(
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return null;
			throw error;
		},
	);
	if (log === null) {
		const format = await git(["rev-parse", "--show-ref-format"], opts);
		return format.trim() === "reftable" ? withNamed(stands, opts) : null;
	}
	const entries = log
		.split("\n")
		.filter(Boolean)
		.map((line) => line.split(" ", 2));
	if (entries.length !== stands.length) return null;
	const all: Stand[] = [];
	for (const [i, stand] of stands.entries()) {
		const [old = "", sha] = entries[i] as string[];
		if (sha !== stand.sha) return null;
		if (!/^0+$/.test(old) && old !== all.at(-1)?.sha)
			all.push({ sha: old, parents: [], how: "" });
		all.push(stand);
	}
	return all;
}

async function rebasing(opts: GitOptions): Promise<boolean> {
	const dirs = await git(
		["rev-parse", "--git-path", "rebase-merge", "--git-path", "rebase-apply"],
		opts,
	);
	for (const dir of dirs.split(/\r?\n/).filter(Boolean))
		try {
			await lstat(resolve(opts.cwd, dir));
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	return false;
}

/** A rebase as it ended: `finished` is git's own word, which it writes only when a branch was checked out. */
function rebaseFrom(stands: Stand[], start: number) {
	let tip = start;
	for (let i = start + 1; i < stands.length; i++) {
		const { how } = stands[i] as Stand;
		const step = rebaseStep(how);
		if (step === "finish") return { finished: true, tip: i };
		if (step === "start" || !(step || how.startsWith("commit"))) break;
		tip = i;
	}
	return { finished: false, tip };
}

/**
 * Whether the worktree left a commit that `saved` does not find anywhere else. A commit that
 * was amended, or that a rebase carried over, was replaced and does not count. A log that is
 * missing, or does not go back to `start`, cannot say, so it counts; so does a rebase under way.
 * A null `start` is a worktree git began logging only at its first move.
 */
export async function leftBehind(
	opts: GitOptions,
	start: string | null | undefined,
	saved: (rev: string) => Promise<boolean>,
): Promise<boolean> {
	if (await rebasing(opts)) return true;
	const logged = await standsOf(opts);
	const first = logged[0];
	if (!first) return start !== null;
	// An earlier version recorded no start; git's own first line for a new checkout names no action.
	if (
		start !== null &&
		first.sha !== start &&
		!/^(?:clone: .*)?$/.test(first.how)
	)
		return true;
	const stands = await withExpired(logged, opts);
	if (!stands) return true;
	/** By commit, where in the log it was last left without being replaced or built on. */
	const left = new Map<string, number>();
	for (let i = 1; i < stands.length; i++) {
		const from = (stands[i - 1] as Stand).sha;
		const to = stands[i] as Stand;
		left.delete(to.sha);
		if (to.sha === from || to.parents.includes(from)) continue;
		const step = rebaseStep(to.how);
		if (to.how.startsWith("commit (amend)") || (step && step !== "start"))
			continue;
		if (step && rebaseFrom(stands, i).finished) continue;
		left.set(from, i);
	}
	for (const [sha, i] of left) {
		if (await saved(sha)) continue;
		const to = stands[i] as Stand;
		if (await gitOk(["merge-base", "--is-ancestor", sha, to.sha], opts))
			continue;
		if (rebaseStep(to.how) !== "start") return true;
		const { sha: tip } = stands[rebaseFrom(stands, i).tip] as Stand;
		if (!(await carriedOver(sha, tip, opts, saved))) return true;
	}
	return false;
}

/** Every commit of `old` that is nowhere else has one with the same change in `tip`. */
async function carriedOver(
	old: string,
	tip: string,
	opts: GitOptions,
	saved: (rev: string) => Promise<boolean>,
): Promise<boolean> {
	// `git cherry` leaves merges out, so one of them is never known to be carried over.
	const merges = await git(["rev-list", "--merges", old, `^${tip}`], opts);
	const missing = (await git(["cherry", tip, old], opts))
		.split(/\r?\n/)
		.filter((line) => line.startsWith("+ "))
		.map((line) => line.slice(2));
	for (const sha of [...merges.split(/\r?\n/).filter(Boolean), ...missing])
		if (!(await saved(sha))) return false;
	return true;
}
