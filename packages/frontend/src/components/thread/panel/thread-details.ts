// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext, ThreadLinks } from "@prismalens/contracts";

const OS_WORD: Record<ThreadContext["machine"]["os"], string> = {
	windows: "Windows",
	macos: "macOS",
	linux: "Linux",
	other: "",
};

type Workspace = NonNullable<ThreadContext["workspace"]>;
const folderName = (cwd: string) =>
	cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
// A single worktree's repo is always named "repo": its source names it instead.
const reposName = (w: Workspace, source: string | null) =>
	w.repos.length > 1 ? `${w.repos[0]?.name} + ${w.repos.length - 1}` : source;
/**
 * Each layout's name for its place, never an internal folder (#1101 category 21): a worktree
 * by its repo, a scratch folder by what it is, the person's own folder by its name.
 */
const LAYOUT_PLACE: Record<
	Workspace["layout"],
	(w: Workspace, source: string | null) => string | null
> = {
	unmapped: () => "Scratch folder",
	single: reposName,
	multi: reposName,
	folder: (w) => folderName(w.cwd),
	in_place: (w) => folderName(w.cwd),
};

/** Threads and sub-agents it started, and how many run now, from stored links (#1176 D16). */
export function startedCount(links: ThreadLinks | undefined): {
	count: number;
	running: number;
} {
	const started = links?.started ?? [];
	const subagents = links?.subagents ?? [];
	return {
		count: started.length + subagents.length,
		running:
			started.filter((l) => l.state === "running").length +
			subagents.filter((s) => s.state === "running").length,
	};
}

type Repo = Workspace["repos"][number];

/** What the box says of a thread's place and code, from the context its page already reads. */
export interface BoxFacts {
	machine: string;
	/** Read on another computer than the one the thread works on. */
	elsewhere: boolean;
	/** The project's name, else the folder it works in; `path` is the full folder. */
	place: { name: string; path?: string } | null;
	/** The folder was removed: nothing in it can be opened, committed or pushed. */
	gone: boolean;
	branch: string | null;
	/** A worktree on no branch: its tip's short sha, and the branch it was cut from (#1176 F2). */
	detached: { tip: string; from: string | null } | null;
	/** Commits against the branch's upstream; null with none. */
	sync: { ahead: number; behind: number } | null;
	/** Live changes over every repository; null when none could be read. */
	changes: { added: number; removed: number } | null;
}

export function boxFacts(o: {
	context: ThreadContext;
	/** The repository the box's Git rows are about. */
	repo: Repo | undefined;
	/** The project's name, when the thread has one. */
	project?: string | null;
	/** The repo URL or folder the worktree came from, which names it when nothing else does. */
	source?: string | null;
}): BoxFacts {
	const { context, repo } = o;
	const { machine, workspace: ws } = context;
	const os = OS_WORD[machine.os];
	const source = o.source ? folderName(o.source).replace(/\.git$/, "") : null;
	const name =
		o.project ??
		(context.kind === "project" ? context.project.name : null) ??
		(ws ? (LAYOUT_PLACE[ws.layout](ws, source) ?? "Worktree") : null);
	const counted = (ws?.repos ?? []).filter(
		(r) => r.additions !== null && r.deletions !== null,
	);
	return {
		machine: os ? `${machine.hostName} · ${os}` : machine.hostName,
		elsewhere: !machine.isHost,
		place: name ? { name, ...(ws?.cwd ? { path: ws.cwd } : {}) } : null,
		gone: !!repo?.missing,
		branch: repo?.branch ?? null,
		detached:
			!repo?.branch && repo?.detached && repo.tip
				? { tip: repo.tip.slice(0, 7), from: repo.from ?? null }
				: null,
		sync:
			repo?.branch &&
			typeof repo.ahead === "number" &&
			typeof repo.behind === "number"
				? { ahead: repo.ahead, behind: repo.behind }
				: null,
		changes: counted.length
			? {
					added: counted.reduce((n, r) => n + (r.additions ?? 0), 0),
					removed: counted.reduce((n, r) => n + (r.deletions ?? 0), 0),
				}
			: null,
	};
}
