// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The commits a thread's branch holds over its base, for the row's commit badge (#1020).
 * Excluding all the base reaches, a moved or merged-in base never changes it.
 */
import { branchAt } from "@prismalens/agent-host";
import type { RunWorkspace } from "@prismalens/wire";
import {
	GIT_PROBE_TIMEOUT_MS,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import * as clock from "../../host/clock.js";
import { baseEnv } from "./worktree-changes.js";

const git = async (cwd: string, args: string[]): Promise<string> =>
	(
		await spawnGit(["--no-replace-objects", ...args], {
			cwd,
			timeoutMs: GIT_PROBE_TIMEOUT_MS,
			env: baseEnv(),
		})
	).stdout.trim();

/**
 * The base's tips, remote and local: either may be behind the other. A thread working on the
 * base branch itself is measured against the remote alone, or it would hold nothing of its own.
 */
async function basesOf(
	dir: string,
	from: string,
	remote = "origin",
): Promise<string[]> {
	const tip = (ref: string) =>
		git(dir, ["rev-parse", "--verify", "-q", ref]).catch(() => "");
	const [upstream, tracked, local, now] = await Promise.all([
		tip(`${from}@{upstream}`),
		tip(`refs/remotes/${remote}/${from}`),
		tip(`refs/heads/${from}`),
		branchAt(dir),
	]);
	const known = [upstream, tracked].filter(Boolean);
	return now === from && known.length
		? known
		: [...known, local].filter(Boolean);
}

async function repoCommits(
	repo: RunWorkspace["repos"][number],
): Promise<number | null> {
	if (!repo.from) return null;
	try {
		const bases = await basesOf(
			repo.dir,
			repo.from,
			repo.base?.remote ?? undefined,
		);
		if (!bases.length) return null;
		const n = Number(
			await git(repo.dir, [
				"rev-list",
				"--count",
				"--no-merges",
				"HEAD",
				"--not",
				...bases,
				// The remote may be rewound: what the thread started on is never its own.
				...(repo.base ? [repo.head] : []),
			]),
		);
		return Number.isFinite(n) ? n : null;
	} catch {
		return null;
	}
}

const TTL_MS = 15_000;
const GIT_LAYOUTS = new Set<RunWorkspace["layout"]>([
	"single",
	"multi",
	"in_place",
]);
const cache = new Map<string, { at: number; count: Promise<number | null> }>();

/** The workspace's commits over each repo's base, summed; null when no repo can tell. */
export function workspaceCommits(
	ws: RunWorkspace | null,
	now = clock.now(),
): Promise<number | null> {
	if (!ws || !GIT_LAYOUTS.has(ws.layout)) return Promise.resolve(null);
	const key = ws.repos.map((r) => `${r.dir}\0${r.from ?? ""}`).join("\0");
	const kept = cache.get(key);
	if (kept && now - kept.at < TTL_MS) return kept.count;
	const count = Promise.all(ws.repos.map(repoCommits)).then((all) => {
		const known = all.filter((n): n is number => n !== null);
		return known.length ? known.reduce((a, b) => a + b, 0) : null;
	});
	cache.set(key, { at: now, count });
	if (cache.size > 500) cache.delete(cache.keys().next().value as string);
	return count;
}
