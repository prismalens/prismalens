// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A thread's worktree deleted outside PrismaLens: noticed before a turn, never rebuilt in silence.
 * A folder on a drive that does not answer is unreachable, not gone.
 */
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, parse, relative, resolve } from "node:path";
import { lostWorktree } from "@prismalens/agent-host";
import type { RunWorkspace, RunWorkspaceRepo } from "@prismalens/wire";
import { mirrorPathFor } from "../../agents/harness/repo-source.service.js";
import {
	defaultWorktreeRoot,
	removalsReported,
	worktreeRoots,
} from "../../agents/harness/run-worktree.js";
import * as clock from "../../host/clock.js";
import { sameCheckout } from "./checkout-lease.js";

const LOOK_MS = 3000;

async function look(path: string): Promise<"here" | "gone" | "unknown"> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			lstat(path).then(
				() => "here" as const,
				(e: NodeJS.ErrnoException) =>
					e.code === "ENOENT" || e.code === "ENOTDIR"
						? ("gone" as const)
						: ("unknown" as const),
			),
			new Promise<"unknown">((done) => {
				timer = clock.setTimeout(() => done("unknown"), LOOK_MS);
			}),
		]);
	} finally {
		clock.clearTimeout(timer);
	}
}

const inside = (root: string, dir: string) => {
	const rel = relative(root, dir);
	return rel !== "" && !rel.startsWith("..") && resolve(root, rel) === dir;
};

/**
 * One worktree folder: gone only while the folder that holds every thread's worktrees is there.
 * An unplugged drive answers "no such file" for both.
 */
export async function worktreeState(
	dir: string,
	roots: readonly string[] = worktreeRoots(),
): Promise<"here" | "gone" | "unreachable"> {
	const state = await look(dir);
	if (state === "here") return "here";
	if (state === "unknown") return "unreachable";
	const root = roots.find((r) => inside(r, resolve(dir)));
	if (!root) return "unreachable";
	// The default one is in the person's own home: when it is missing, it was deleted.
	if (resolve(root) === resolve(defaultWorktreeRoot()))
		return (await look(dirname(root))) === "unknown" ? "unreachable" : "gone";
	if ((await look(root)) === "here") return "gone";
	return (await sameDisk(root)) ? "gone" : "unreachable";
}

/**
 * Whether a missing folder was deleted rather than unplugged: its Windows drive answers, or it was
 * in the person's home. Elsewhere an empty mount point looks the same as a deleted folder.
 */
async function sameDisk(root: string): Promise<boolean> {
	const at =
		process.platform === "win32"
			? parse(resolve(root)).root
			: inside(homedir(), resolve(root))
				? dirname(resolve(root))
				: null;
	return !!at && (await look(at)) === "here";
}

export interface WorktreesState {
	gone: RunWorkspaceRepo[];
	unreachable: RunWorkspaceRepo[];
}

/**
 * The thread's worktrees that are not there, of those `kept` answers: one PrismaLens removed by its
 * own rule is made again in silence. A missing folder still in `kept` may be one PrismaLens is just
 * removing, so `kept` is read again after any removal under way. A borrowed folder has its own check.
 */
export async function missingWorktrees(
	ws: RunWorkspace,
	kept: () => Promise<readonly string[]>,
): Promise<WorktreesState> {
	const out: WorktreesState = { gone: [], unreachable: [] };
	if (ws.layout !== "single" && ws.layout !== "multi") return out;
	const states = await Promise.all(ws.repos.map((r) => worktreeState(r.dir)));
	const missing = async () => {
		const dirs = await kept();
		return ws.repos.flatMap((repo, i) =>
			states[i] !== "here" && dirs.some((k) => sameCheckout(k, repo.dir))
				? [{ repo, state: states[i] }]
				: [],
		);
	};
	if (states.every((s) => s === "here") || !(await missing()).length)
		return out;
	// Only this thread's: another thread's teardown may run for as long as it likes.
	await removalsReported(ws.repos.map((r) => r.dir));
	for (const { repo, state } of await missing())
		(state === "gone" ? out.gone : out.unreachable).push(repo);
	return out;
}

/**
 * Where a deleted worktree starts again. `start` is the commit the thread began at, or was last
 * made again at: commits made since are not found.
 */
export interface RecreateFrom {
	dir: string;
	name: string;
	from: "branch" | "commit" | "start";
	branch: string | null;
	head: string;
}

export async function recreateFrom(
	repo: RunWorkspaceRepo,
): Promise<RecreateFrom> {
	const source =
		repo.sourceKind === "folder" ? repo.url : mirrorPathFor(repo.url);
	const last = repo.recovered ?? repo;
	const lost = await lostWorktree(
		source,
		repo.dir,
		// A mirror's branches are the remote's, never this thread's.
		repo.sourceKind === "folder" ? last.branch : null,
	);
	const at = { dir: repo.dir, name: repo.name };
	if (lost)
		return {
			...at,
			from: lost.branch ? "branch" : "commit",
			branch: lost.branch,
			head: lost.head,
		};
	return { ...at, from: "start", branch: null, head: last.head };
}

export const goneReason = (gone: readonly { dir: string }[]): string =>
	gone.length === 1
		? `The folder ${gone[0]?.dir} is gone.`
		: `${gone.length} of this thread's folders are gone: ${gone.map((r) => r.dir).join(", ")}.`;

export const unreachableReason = (away: readonly { dir: string }[]): string =>
	`PrismaLens can't reach ${away.map((r) => r.dir).join(", ")} now. Reconnect the drive, then send again.`;

/** What the agent is told once its folder was made again. */
export function recreatedNote(made: readonly RecreateFrom[]): string {
	const where = made.map((m) => {
		const at = m.head.slice(0, 12);
		return m.from === "branch"
			? `${m.name}: branch ${m.branch} at ${at}`
			: m.from === "commit"
				? `${m.name}: commit ${at}, on no branch`
				: `${m.name}: commit ${at}, where this thread started; later commits were not found`;
	});
	return [
		"[PrismaLens] This thread's folder was deleted outside PrismaLens, and the user chose to continue in a new worktree at the same path.",
		...where.map((w) => `- ${w}`),
		"Uncommitted changes in the deleted folder are lost. Check the files and git status before you rely on earlier work.",
	].join("\n");
}
