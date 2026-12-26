// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PullRequest,
	RunUsage,
	SubagentSummary,
	ThreadContext,
	ThreadState,
} from "@prismalens/contracts";
import { MERGE_WORD, PR_TONE_WORD, REVIEW_WORD } from "../panel/PullRequests";
import { meterPercent, meterTone } from "../session/session-words";
import type { BoxTone } from "./BoxRow";

type PrFacts = Pick<
	PullRequest,
	"tone" | "checks" | "checkRuns" | "review" | "conflicts" | "mergeState"
>;

export const prTone = (pr: Pick<PullRequest, "tone">): BoxTone | undefined =>
	pr.tone === "failing"
		? "danger"
		: pr.tone === "attention"
			? "warn"
			: undefined;

/** What a pull request's row says after its number: what is wrong by name, else where it stands. */
export function prSays(pr: PrFacts): string {
	const { failed, pending, total, state } = pr.checks;
	if (pr.tone === "failing") {
		const names = new Set(
			pr.checkRuns
				?.filter((r) => r.state === "failing" && !r.cancelled)
				.map((r) => r.name),
		);
		if (names.size) return `${[...names].join(", ")} failed`;
		return failed ? `${failed} failing` : PR_TONE_WORD.failing;
	}
	if (pr.tone === "attention") {
		if (pr.conflicts || pr.mergeState === "conflicts")
			return MERGE_WORD.conflicts?.[0] ?? PR_TONE_WORD.attention;
		if (pr.review === "changes_requested")
			return REVIEW_WORD.changes_requested ?? PR_TONE_WORD.attention;
		const merge = pr.mergeState ? MERGE_WORD[pr.mergeState] : null;
		return merge?.[1] === "attention" ? merge[0] : PR_TONE_WORD.attention;
	}
	if (pr.tone !== "open" && pr.tone !== "ready") return PR_TONE_WORD[pr.tone];
	if (pending) return "Checks running";
	if (state === "none" || state === "unknown" || !total)
		return PR_TONE_WORD[pr.tone];
	return "Checks passed";
}

type Repo = NonNullable<ThreadContext["workspace"]>["repos"][number];

/**
 * Each repository with its pull requests. One alone takes them all; with several, one from a
 * repository the thread has no folder of stands on its own line.
 */
export function reposOf(repos: readonly Repo[], prs: readonly PullRequest[]) {
	const same = (r: Repo, pr: PullRequest) =>
		r.gitRepo?.toLowerCase() === pr.repo.toLowerCase() && r.gitHost === pr.host;
	const loose = new Map<string, PullRequest[]>();
	if (repos.length !== 1)
		for (const pr of prs)
			if (!repos.some((r) => same(r, pr)))
				loose.set(pr.repo, [...(loose.get(pr.repo) ?? []), pr]);
	return {
		repos: repos.map((repo) => ({
			repo,
			prs: repos.length === 1 ? [...prs] : prs.filter((pr) => same(repo, pr)),
		})),
		loose: [...loose].map(([name, its]) => ({ name, prs: its })),
	};
}

export function contextTone(
	usage: RunUsage,
	autoAt: number | null | undefined,
): BoxTone | undefined {
	const tone = meterTone(meterPercent(usage.used, usage.size), autoAt);
	return tone === "neutral" ? undefined : tone;
}

/** The most pressing tone of the box's rows, for the button it waits behind. */
export function worstTone(
	tones: readonly (BoxTone | undefined)[],
): BoxTone | undefined {
	return tones.includes("danger")
		? "danger"
		: tones.includes("warn")
			? "warn"
			: undefined;
}

/**
 * The sub-agents of the person's last message, oldest first: the ones still running and the ones
 * that ended after it. With that message not loaded, every one it knows.
 */
export function currentSubagents(
	subagents: readonly SubagentSummary[],
	lastMessageAt: string | null,
): SubagentSummary[] {
	const since = lastMessageAt ? Date.parse(lastMessageAt) : 0;
	return subagents
		.filter(
			(s) =>
				s.state === "running" || Date.parse(s.endedAt ?? s.startedAt) >= since,
		)
		.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** The state that presses most among them, for the row that stands for several. */
export const worstSubagent = (subagents: readonly SubagentSummary[]) =>
	(["failed", "running"] as const).find((state) =>
		subagents.some((s) => s.state === state),
	);

/** The agent was given PrismaLens's tools and none of them reached it. */
export function toolsMissing(
	connections: ThreadState["toolConnections"],
): boolean {
	const reached = Object.values(connections ?? {});
	return reached.includes(false) && !reached.includes(true);
}
