// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type DiffScope,
	KEEP_WORDS,
	type RevertBlock,
	type RevertChangesInput,
	type RevertChangesResult,
	type RevertKept,
	type WorktreeChanges,
} from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "@/lib/api/orpc-client";
import { getErrorMessage } from "@/lib/get-error-message";
import { type AnyHost, hostSession, useHost } from "@/lib/host/session";

/**
 * The thread's diff for one scope (#1101 category 16), polled while a turn runs: files and
 * counts only, so the tree paints from one small answer; patches load per file.
 */
export function useScopedChanges(
	runId: string,
	scope: DiffScope,
	turn: number | undefined,
	live: boolean,
) {
	return useQuery({
		...scopedChangesOptions(useHost(), runId, scope, turn),
		refetchInterval: live ? 5000 : false,
		retry: false,
		enabled: runId !== "",
	});
}

/** The query `useScopedChanges` reads, for the route to start as a diff landing matches. */
export function scopedChangesOptions(
	host: AnyHost,
	runId: string,
	scope: DiffScope,
	turn: number | undefined,
) {
	return hostSession(host).orpc.threadRuns.getChanges.queryOptions({
		input: {
			id: runId,
			scope,
			...(turn !== undefined ? { turn: String(turn) } : {}),
			patch: "none",
		},
	});
}

/** One file's patch between two snapshot commits: it never changes, so it is fetched once. */
export function filePatchOptions(
	host: AnyHost,
	runId: string,
	repo: string,
	ends: { from: string; to: string },
	path: string,
) {
	return {
		...hostSession(host).orpc.threadRuns.getChangesPatch.queryOptions({
			input: { id: runId, repo, from: ends.from, to: ends.to, path },
		}),
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 10 * 60_000,
		retry: 1,
	};
}

export function useFilePatch(
	runId: string,
	repo: string,
	ends: { from: string; to: string } | undefined,
	path: string,
	enabled: boolean,
) {
	return useQuery({
		...filePatchOptions(
			useHost(),
			runId,
			repo,
			ends ?? { from: "", to: "" },
			path,
		),
		enabled: enabled && !!ends,
	});
}

/** Files and lines one turn changed, from its snapshots; null until known or with none. */
export function turnCounts(
	data: WorktreeChanges | undefined,
): { files: number; additions: number; deletions: number } | null {
	const ok = data?.repos.filter((r) => r.state === "ok") ?? [];
	if (!ok.length) return null;
	let files = 0;
	let additions = 0;
	let deletions = 0;
	for (const r of ok) {
		if (r.state !== "ok") continue;
		files += r.files.filter((f) => f.status !== "link").length;
		additions += r.additions;
		deletions += r.deletions;
	}
	return { files, additions, deletions };
}

/**
 * One turn's changed files from its start and end snapshots, for the turn's changed-files
 * card (#1104): `turnId` is the seq of the turn's first event.
 */
export function useTurnChanges(runId: string, turnId: number, live = false) {
	const q = useScopedChanges(runId, "turn", turnId, live);
	return { ...q, counts: turnCounts(q.data) };
}

/** The Changes tab's address for one turn: what the card's link opens. */
export function turnChangesSearch(turnId: number) {
	return { panel: "changes" as const, scope: "turn" as const, turn: turnId };
}

export const REVERT_BLOCK_WORDS: Record<RevertBlock, string> = {
	borrowed:
		"This thread works in your own checkout, so PrismaLens only reads it.",
	folder: "This thread works in a plain folder with no history.",
	running: "Stop the agent before reverting; it is still working.",
	"view-only":
		"This device was paired to view and answer. Revert from the host or a device paired to operate.",
};

const REFUSED_WORDS: Record<
	Extract<RevertChangesResult, { state: "refused" }>["reason"],
	string
> = {
	stale: "Changed since you looked. Refresh and try again.",
	conflict: "Changed since the agent's turn, so Undo would lose those edits.",
	blocked: "Revert is not available here.",
	"no-snapshot": "Nothing to revert for this.",
	linked: "A linked file or folder is in the way, so nothing was written.",
	interrupted:
		"Some files may have changed. Open Changes and choose Restore files before trying again.",
	"not-a-hunk": "Revert the whole file for this change.",
	unavailable: "The worktree is not available.",
};

export function refusedWords(
	r: Extract<RevertChangesResult, { state: "refused" }>,
): string {
	if (r.block) return REVERT_BLOCK_WORDS[r.block];
	const base = REFUSED_WORDS[r.reason];
	const said = r.paths.length ? `${base} ${r.paths.join(", ")}` : base;
	const kept = keptWords(r.kept ?? []);
	return kept ? `${said} ${kept}` : said;
}

/** The paths the writer left as the user saved them, each with its reason; null for none. */
export function keptWords(kept: readonly RevertKept[]): string | null {
	if (!kept.length) return null;
	return `Left as you saved them: ${kept.map((k) => `${k.path} (${KEEP_WORDS[k.why]})`).join(", ")}.`;
}

type RevertInput = Omit<RevertChangesInput, "id">;

/** One revert or undo of one target, from whichever place offers it: its success clears its failure. */
export function revertKey(runId: string, i: RevertInput): string {
	const of =
		i.target.kind === "undo" || i.target.kind === "turn"
			? [i.target]
			: [i.repo, i.scope, i.turn ?? null, i.target];
	return `revert:${runId}:${JSON.stringify(of)}`;
}

type RevertNotice = {
	key: string;
	title: string;
	description?: string;
	variant?: "destructive";
};

/** A revert or its undo as a notice: it reads as done only when it wrote a file (#1193). */
export function revertToast(
	r: RevertChangesResult,
	done: string,
	not: string,
	key: string,
): RevertNotice {
	if (r.state === "refused")
		return {
			key,
			title: not,
			description: refusedWords(r),
			variant: "destructive",
		};
	const kept = keptWords(r.kept ?? []) ?? undefined;
	if (!r.paths.length)
		return { key, title: not, description: kept, variant: "destructive" };
	return kept ? { key, title: done, description: kept } : { key, title: done };
}

/** Revert and Undo; refetches every scope after. */
export function useRevert(runId: string) {
	const { orpc } = useHost();
	const client = useQueryClient();
	return useMutation({
		meta: { ownError: "revertOrSay shows its own toast" },
		mutationFn: (input: Omit<RevertChangesInput, "id">) =>
			orpc.threadRuns.revertChanges.call({ id: runId, ...input }),
		onSettled: () =>
			client.invalidateQueries({
				queryKey: orpc.threadRuns.getChanges.key(),
			}),
	});
}

/** Sends a revert or an undo; one that never got an answer says so in a notice and resolves null. */
export function revertOrSay(
	runId: string,
	revert: ReturnType<typeof useRevert>,
	notice: (t: RevertNotice) => void,
	failed: string,
) {
	return (input: RevertInput, not = failed) =>
		revert.mutateAsync(input).catch((e: unknown) => {
			notice({
				key: revertKey(runId, input),
				title: not,
				description: getErrorMessage(e),
				variant: "destructive",
			});
			return null;
		});
}

/**
 * The snapshot id of the transcript turn that starts at seq `start` and runs until `next`
 * (the following turn's start, or none): the first snapshot taken inside that span.
 */
export function snapshotTurnFor(
	turns: readonly { seq: number }[],
	start: number,
	next: number | null,
): number | null {
	return (
		turns.find((t) => t.seq > start && (next === null || t.seq <= next))?.seq ??
		null
	);
}

/** A turn's files with their added and removed lines, from its snapshots; links and nested repos left out. */
export function turnFilesOf(
	data: WorktreeChanges | undefined,
): { path: string; add: number; del: number }[] {
	return (data?.repos ?? []).flatMap((r) =>
		r.state === "ok"
			? r.files
					.filter((f) => f.status !== "link" && f.status !== "submodule")
					.map((f) => ({
						path: f.path,
						add: f.additions ?? 0,
						del: f.deletions ?? 0,
					}))
			: [],
	);
}

/**
 * One transcript turn's changes from the worktree snapshots, for the turn's changed-files card
 * (#1104): `start` and `next` are the seqs of the messages that open this turn and the next.
 * It counts every file the turn changed, whether or not an edit call named it.
 */
export function useTranscriptTurnChanges(
	runId: string,
	seq: { start: number; next: number | null },
) {
	const { orpc } = useHost();
	const all = useScopedChanges(runId, "all", undefined, false);
	const ok = all.data?.repos.find((r) => r.state === "ok" && r.scoped);
	const turns = ok?.state === "ok" ? (ok.scoped?.turns ?? []) : [];
	const turnId = snapshotTurnFor(turns, seq.start, seq.next);
	const turn = useQuery({
		...orpc.threadRuns.getChanges.queryOptions({
			input: {
				id: runId,
				scope: "turn",
				turn: String(turnId ?? 0),
				patch: "none",
			},
		}),
		enabled: turnId !== null,
		retry: false,
	});
	return {
		turnId,
		repo: ok?.repo ?? null,
		counts: turnId === null ? null : turnCounts(turn.data),
		files: turnId === null ? [] : turnFilesOf(turn.data),
	};
}
