// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import {
	type HarnessStatus,
	type PullRequest,
	type RunUsage,
	type SubagentSummary,
	type ThreadState,
	type UsageLimits,
	type UsageWindow,
	usageWindowState,
} from "@prismalens/contracts";
import { levelSandbox, sandboxLine } from "@/lib/access-levels";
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

/** The agent's plan windows that still count: read, and not past their reset. */
export function liveWindows(
	limits: UsageLimits | undefined,
	agent: string | null | undefined,
	now: number,
): UsageWindow[] {
	return (limits?.agents.find((a) => a.agent === agent)?.windows ?? [])
		.filter(
			(w) =>
				w.usedPercent !== null &&
				!(w.resetsAt && Date.parse(w.resetsAt) <= now),
		)
		.sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0));
}

export function limitTone(w: UsageWindow): BoxTone | undefined {
	const state = usageWindowState(w);
	return state === "full" ? "danger" : state === "near" ? "warn" : undefined;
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

/** Failed first, then running, each newest first: the sub-agents the box draws one by one. */
export function liveSubagents(
	subagents: readonly SubagentSummary[],
): SubagentSummary[] {
	const newest = (state: SubagentSummary["state"]) =>
		subagents
			.filter((s) => s.state === state)
			.sort((a, b) =>
				(b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt),
			);
	return [...newest("failed"), ...newest("running")];
}

/** What is wrong with how the agent runs here: no sandbox at its level, or no tools reached. */
export function warnings(o: {
	access: AccessLevel | null;
	harness: HarnessStatus | undefined;
	toolConnections?: ThreadState["toolConnections"];
}): { sandbox: string | null; tools: boolean } {
	const check = o.access ? levelSandbox(o.harness, o.access) : undefined;
	const reached = Object.values(o.toolConnections ?? {});
	return {
		sandbox: check?.state === "none" ? sandboxLine(check) : null,
		tools: reached.includes(false) && !reached.includes(true),
	};
}
