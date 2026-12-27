// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The commit a thread's changes are measured from. Its agent may move to a newer or another
 * base, so the worktree's HEAD reflog tells the commits made here from those that arrived.
 */
import {
	GIT_PROBE_TIMEOUT_MS,
	spawnGit,
} from "../../agents/harness/git-spawn.js";

/** Reflog subjects of the moves that write a commit; a checkout, reset or fast-forward writes none. */
const MADE =
	/^(commit\b|cherry-pick: (?!fast-forward)|revert: |am: |rebase\b.*\((pick|reword|edit|squash|fixup|continue|merge)\)|.*: Merge made by )/;

const KEPT_MAX = 200;
const kept = new Map<string, string>();

/** `from` is the branch the workspace was opened from, if known. */
export async function threadBase(
	root: string,
	repo: { head: string; from?: string | null },
	head: string,
	env: Record<string, string>,
): Promise<string> {
	const start = repo.head;
	if (head === start) return start;
	const key = [root, start, head, repo.from].join("\0");
	let base = kept.get(key);
	if (base) return base;
	const git = async (args: string[]) =>
		(
			await spawnGit(["--no-replace-objects", ...args], {
				cwd: root,
				timeoutMs: GIT_PROBE_TIMEOUT_MS,
				env,
			})
		).stdout.trim();
	const mergeBase = () => git(["merge-base", start, head]).catch(() => start);
	try {
		const reflog = await git([
			"log",
			"-g",
			"--no-show-signature",
			"--format=%H%x09%gs",
			"HEAD",
		]);
		// No reflog (`core.logAllRefUpdates` off): nothing says which commits were made here.
		base = reflog
			? await madeOn(git, reflog, start, head, repo.from)
			: await mergeBase();
	} catch {
		return (await mergeBase()) || start;
	}
	if (kept.size >= KEPT_MAX) kept.clear();
	kept.set(key, base);
	return base;
}

async function madeOn(
	git: (args: string[]) => Promise<string>,
	reflog: string,
	start: string,
	head: string,
	from: string | null | undefined,
): Promise<string> {
	const holds = (commit: string, ref: string) =>
		git(["merge-base", "--is-ancestor", commit, ref]).then(
			() => true,
			() => false,
		);
	const onBaseBranch = async (commit: string) => {
		const remote = ["refs/remotes/origin/HEAD"];
		if (from) remote.push(`${from}@{upstream}`, `refs/remotes/origin/${from}`);
		for (const ref of remote) if (await holds(commit, ref)) return true;
		// A local `from` that holds HEAD is the thread's own branch, not its base.
		const local = `refs/heads/${from}`;
		return !!from && !(await holds(head, local)) && holds(commit, local);
	};
	const made = new Set(
		reflog.split("\n").flatMap((line) => {
			const [sha, subject] = line.split("\t");
			return sha && MADE.test(subject ?? "") ? [sha] : [];
		}),
	);
	// HEAD's own line since the start, newest first, each commit with all its parents.
	const chain = (
		await git(["rev-list", "--first-parent", "--parents", head, "--not", start])
	)
		.split("\n")
		.filter(Boolean)
		.map((line) => line.split(" "));
	const oldest = chain.findLastIndex(([sha]) => made.has(sha as string));
	// Nothing on this line was made here: HEAD itself is what the thread stands on.
	if (oldest < 0) return head;
	let base = chain[oldest]?.[1] ?? start;
	// A merge of a newer base branch moves the base up to it; a merged side branch stays the thread's.
	for (const [sha, , ...merged] of chain.slice(0, oldest + 1).reverse()) {
		if (!made.has(sha as string)) continue;
		for (const parent of merged) {
			if (made.has(parent)) continue;
			if ((await holds(base, parent)) && (await onBaseBranch(parent)))
				base = parent;
		}
	}
	return base;
}
