// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type PrCheckRun,
	type PrChecks,
	type PrHostTerms,
	type PrMergeState,
	type PrReview,
	type PrTone,
	type PullRequest,
	prHostTerms,
	prLabel,
} from "@prismalens/contracts";
import {
	ChevronRight,
	GitMerge,
	GitPullRequest,
	GitPullRequestClosed,
	GitPullRequestDraft,
	type LucideIcon,
} from "lucide-react";
import type { StatusKind } from "@/components/kit/Status";
import { cn } from "@/lib/utils";

/** The word beside every tone mark: colour never speaks alone. */
export const PR_TONE_WORD: Record<PrTone, string> = {
	ready: "Ready",
	open: "Open",
	draft: "Draft",
	attention: "Needs attention",
	failing: "Failing",
	merged: "Merged",
	closed: "Closed",
	unknown: "Unknown",
};

/** A change request's tone in the kit's closed set of statuses (sheet §0.6). */
export const PR_STATUS: Record<PrTone, StatusKind> = {
	failing: "failed",
	attention: "question",
	ready: "done",
	open: "idle",
	draft: "idle",
	merged: "settled",
	closed: "settled",
	unknown: "idle",
};

const TONE_ICON: Record<PrTone, LucideIcon> = {
	ready: GitPullRequest,
	open: GitPullRequest,
	draft: GitPullRequestDraft,
	attention: GitPullRequest,
	failing: GitPullRequest,
	merged: GitMerge,
	closed: GitPullRequestClosed,
	unknown: GitPullRequest,
};

export const REVIEW_WORD: Partial<Record<PrReview, string>> = {
	approved: "Approved",
	changes_requested: "Changes requested",
	review_required: "Review required",
};

/** The merge state's word and tone; `unknown` says nothing. */
export const MERGE_WORD: Record<PrMergeState, [string, PrTone] | null> = {
	clean: ["Can merge", "ready"],
	blocked: ["Merge blocked", "attention"],
	behind: ["Behind base", "attention"],
	conflicts: ["Merge conflict", "attention"],
	unstable: ["Merge waits on checks", "attention"],
	draft: null,
	unknown: null,
};

const passingCount = (c: PrChecks) =>
	Math.max(
		0,
		c.total - c.failed - c.pending - (c.skipped ?? 0) - (c.cancelled ?? 0),
	);
const runningCount = (c: PrChecks) => Math.max(0, c.pending - (c.waiting ?? 0));

/** `7/9`: passing of all; null when the host reports no checks. */
export function passingOf(c: PrChecks): string | null {
	if (c.state === "none" || c.state === "unknown" || c.total === 0) return null;
	return `${passingCount(c)}/${c.total}`;
}

/** `7/9 checks`, `7/9 jobs`: in the host's terms (#1122). */
export function checksCount(
	c: PrChecks,
	terms: PrHostTerms = prHostTerms(null),
): string | null {
	const n = passingOf(c);
	return n ? `${n} ${terms.checks}` : null;
}

/** What is not passing, each with its tone: `1 failing`, `1 running`; else `9 passing`. */
export function checksParts(
	c: PrChecks,
): { text: string; tone: "danger" | "running" | "ok" | "quiet" }[] | null {
	if (c.state === "none" || c.state === "unknown" || c.total === 0) return null;
	const parts = [
		...(c.failed
			? [{ text: `${c.failed} failing`, tone: "danger" as const }]
			: []),
		...(runningCount(c)
			? [{ text: `${runningCount(c)} running`, tone: "running" as const }]
			: []),
		...(c.waiting
			? [{ text: `${c.waiting} waiting`, tone: "quiet" as const }]
			: []),
		...(c.skipped
			? [{ text: `${c.skipped} skipped`, tone: "quiet" as const }]
			: []),
		...(c.cancelled
			? [{ text: `${c.cancelled} cancelled`, tone: "quiet" as const }]
			: []),
	];
	return parts.length
		? parts
		: [{ text: `${c.total} passing`, tone: "ok" as const }];
}

/** Every count in words, for a hint: `7 of 9 checks passing · 1 failing · 1 running`. */
export function checksTitle(
	c: PrChecks,
	terms: PrHostTerms = prHostTerms(null),
): string | null {
	if (c.state === "none" || c.state === "unknown" || c.total === 0) return null;
	const passing = passingCount(c);
	return [
		`${passing} of ${c.total} ${terms.checks} passing`,
		...(c.failed ? [`${c.failed} failing`] : []),
		...(runningCount(c) ? [`${runningCount(c)} running`] : []),
		...(c.waiting ? [`${c.waiting} waiting`] : []),
		...(c.skipped ? [`${c.skipped} skipped`] : []),
		...(c.cancelled ? [`${c.cancelled} cancelled`] : []),
	].join(" · ");
}

/** `2 failing · 1 running of 9`; null when the host reports no checks. */
export function checksLine(c: PrChecks): string | null {
	if (c.state === "none" || c.state === "unknown" || c.total === 0) return null;
	const parts = [
		...(c.failed ? [`${c.failed} failing`] : []),
		...(runningCount(c) ? [`${runningCount(c)} running`] : []),
		...(c.waiting ? [`${c.waiting} waiting`] : []),
		...(c.skipped ? [`${c.skipped} skipped`] : []),
		...(c.cancelled ? [`${c.cancelled} cancelled`] : []),
	];
	return parts.length
		? `${parts.join(" · ")} of ${c.total}`
		: `${c.total} passing`;
}

/** The Checks tab with no run list: the host's count when it gave one, never "none" beside 6/6. */
export function noRunsText(
	c: PrChecks,
	terms: PrHostTerms = prHostTerms(null),
): string {
	const line = checksLine(c);
	return line ? `${line}, no details` : `No ${terms.checks} reported`;
}

/** A PR's watch as the panel reads it: the contract's `PrWatch` fits, and a partial one renders too. */
export interface PrWatch {
	state: "watching" | "waiting" | "disconnected" | "expired" | "stopped";
	reason?: string | null;
	since?: string | null;
	until?: string | null;
}

/** The watch's one quiet line. */
export function watchLine(w: PrWatch): string {
	switch (w.state) {
		case "watching":
			return "Watching checks and reviews";
		case "waiting":
			return "Update waiting for the agent";
		case "disconnected":
			return "Host unreachable, retrying";
		case "expired":
			return w.reason ? `Stopped watching: ${w.reason}` : "Stopped watching";
		case "stopped":
			return w.reason ? `Stopped: ${w.reason}` : "Stopped";
	}
}

export const watching = (w: PrWatch) =>
	w.state === "watching" || w.state === "waiting" || w.state === "disconnected";

export const RUN_TONE: Record<PrCheckRun["state"], PrTone> = {
	passing: "ready",
	failing: "failing",
	pending: "attention",
	neutral: "unknown",
};
export const RUN_WORD: Record<PrCheckRun["state"], string> = {
	passing: "Passing",
	failing: "Failing",
	pending: "Running",
	neutral: "Neutral",
};
const RUN_ORDER: Record<PrCheckRun["state"], number> = {
	failing: 0,
	pending: 1,
	neutral: 2,
	passing: 3,
};

/** Failing first, then running, neutral and passing; required before optional, then by name. */
export function sortedRuns(runs: PrCheckRun[]): PrCheckRun[] {
	const optional = (r: PrCheckRun) => (r.required === false ? 1 : 0);
	return [...runs].sort(
		(a, b) =>
			RUN_ORDER[a.state] - RUN_ORDER[b.state] ||
			optional(a) - optional(b) ||
			a.name.localeCompare(b.name),
	);
}

/** The checks by state, in `sortedRuns` order, each group with its count. */
export function runGroups(
	runs: PrCheckRun[],
): { state: PrCheckRun["state"]; runs: PrCheckRun[] }[] {
	const out: { state: PrCheckRun["state"]; runs: PrCheckRun[] }[] = [];
	for (const r of sortedRuns(runs)) {
		const last = out.at(-1);
		if (last?.state === r.state) last.runs.push(r);
		else out.push({ state: r.state, runs: [r] });
	}
	return out;
}

/** What the PR answers, from the thread's incident and report (#1101 category 15 item 6). */
export interface PrAnswers {
	incidentNumber?: number | null;
	cause?: string | null;
}

export type PullRequestView = Omit<PullRequest, "watch"> & { watch?: PrWatch };

/** Where the row sends its actions; each absent hides its control. */
export interface PrRowActions {
	/** The thread whose PR this is: reads a check's log tail when it is not kept yet. */
	threadId?: string;
	/** Surface F's watch routes. */
	onWatch?: (pr: PullRequestView, on: boolean) => void;
	/** Opens a review thread's file at its line in the thread's diff. */
	onOpenFile?: (pr: PullRequestView, path: string, line: number | null) => void;
	/** Drafts a message in the composer; defaults to the composer's own seam. */
	onDraft?: (text: string) => void;
	/** This thread's workspace is on the PR's branch, so it may be asked to fix it (#1176 D5). */
	own?: boolean;
}

/** A check's key across re-runs: its app, its workflow run or suite, its name (#1176). */
export function checkIdent(r: PrCheckRun): string {
	return `${r.appId ?? "status"}:${r.group ?? ""}:${r.name}`;
}

/** A failing check a fix thread can start from: not cancelled, with an id the host knows. */
export const fixableRun = (r: PrCheckRun) =>
	r.state === "failing" && !r.cancelled && !!r.id;

/**
 * What the Checks tab shows past the failing rows (#1176 D2): the non-failing count from the
 * summary, the kept non-failing runs, how many more only the host lists, and failing runs dropped.
 */
export function otherCount(
	checks: PrChecks,
	runs: readonly PrCheckRun[],
): { others: number; kept: number; more: number; moreFailing: number } {
	const failingKept = runs.filter((r) => r.state === "failing").length;
	const kept = runs.length - failingKept;
	const others = Math.max(checks.total - checks.failed, kept);
	return {
		others,
		kept,
		more: Math.max(0, others - kept),
		moreFailing: Math.max(0, checks.failed - failingKept),
	};
}

/**
 * Only the mark carries colour (sheet §9.1): failing is the error colour,
 * needs-attention the warning colour, every other state stays neutral.
 */
export function prMarkClass(tone: PrTone): string {
	if (tone === "failing") return "text-danger";
	if (tone === "attention") return "text-warn";
	return "text-text-3";
}

export const prIcon = (tone: PrTone): LucideIcon => TONE_ICON[tone];

/** `Failing 7/9`: the state word and the passing count, as one quiet phrase. */
export function prSummary(pr: Pick<PullRequest, "tone" | "checks">): string {
	const words = checksParts(pr.checks)
		?.map((p) => p.text)
		.join(" · ");
	// A failing PR's counts already say "failing".
	return [pr.tone === "failing" && words ? null : PR_TONE_WORD[pr.tone], words]
		.filter(Boolean)
		.join(" ");
}

/**
 * One PR as one line (sheet §3): its mark, `#412` and title, `1 failing · 1 running`.
 * The line opens the PR view; nothing expands in place.
 */
export function PullRequestRow({
	pr,
	focused,
	onOpen,
}: {
	pr: PullRequestView;
	focused?: boolean;
	onOpen: (prId: string) => void;
}) {
	const Icon = TONE_ICON[pr.tone];
	return (
		<li data-testid="pr-row" data-tone={pr.tone}>
			<button
				type="button"
				onClick={() => onOpen(pr.id)}
				className={cn(
					"group/line flex h-7 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-body outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent max-md:h-auto max-md:min-h-11!",
					focused && "bg-surface-3",
				)}
				aria-label={`${prLabel(pr.host, pr.number)}, ${prSummary(pr)}. Open it`}
			>
				<Icon
					className={cn(
						"size-3.5 shrink-0 stroke-[1.75]",
						prMarkClass(pr.tone),
					)}
					aria-hidden
				/>
				<span className="shrink-0 text-text-1 tabular-nums">
					{prHostTerms(pr.host).numberPrefix}
					{pr.number}
				</span>
				<span className="min-w-0 flex-1 truncate text-text-2">
					{pr.title ?? pr.repo}
				</span>
				<span
					className="shrink-0 text-meta text-text-3 tabular-nums"
					data-testid="pr-tone-word"
				>
					{prSummary(pr)}
				</span>
				<ChevronRight aria-hidden className="size-3.5 shrink-0 text-text-3" />
			</button>
		</li>
	);
}

export function PullRequestList({
	prs,
	focusId,
	onOpen,
}: {
	prs: PullRequestView[];
	focusId?: string;
	onOpen: (prId: string) => void;
}) {
	return (
		<ul className="m-0 flex list-none flex-col p-0" data-testid="pr-list">
			{prs.map((pr) => (
				<PullRequestRow
					key={pr.id}
					pr={pr}
					focused={pr.id === focusId}
					onOpen={onOpen}
				/>
			))}
		</ul>
	);
}
