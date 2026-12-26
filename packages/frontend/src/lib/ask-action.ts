// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The words and tone of an approval that carries its action as facts (`AskAction`). What the
 * host never said stays absent here too: no count, no zero, no guess.
 */
import {
	type AskAction,
	type AskActionChecks,
	askActionTitle,
	type PrHost,
	type PullRequest,
	prHostTerms,
} from "@prismalens/contracts";

export const counted = (n: number, one: string) =>
	`${n} ${n === 1 ? one : `${one}s`}`;

const REQUESTS = [
	"merge",
	"auto_merge_on",
	"auto_merge_off",
	"mark_ready",
] as const;
/** An act on a pull request that already stands. */
export type AskRequest = Extract<
	AskAction,
	{ kind: (typeof REQUESTS)[number] }
>;
export const isRequest = (a: AskAction): a is AskRequest =>
	(REQUESTS as readonly string[]).includes(a.kind);

/** The act with what the thread's own pull request says, where the ask was shown before its host answered. */
export function withRequest(
	a: AskAction,
	prs: readonly PullRequest[] | undefined,
): AskAction {
	if (!isRequest(a) || (a.title && a.base)) return a;
	const pr = prs?.find((p) =>
		a.number
			? p.number === a.number && p.repo.toLowerCase() === a.repository
			: p.state === "open" && !!p.headRef && p.headRef === a.head,
	);
	if (!pr) return a;
	return {
		...a,
		number: pr.number,
		url: pr.url,
		...(pr.title ? { title: pr.title } : {}),
		...(pr.headRef ? { head: pr.headRef } : {}),
		...(pr.baseRef ? { base: pr.baseRef } : {}),
	};
}

const METHOD = {
	merge: "Merge",
	squash: "Squash and merge",
	rebase: "Rebase and merge",
} as const;

const HOST: Record<PrHost, string> = {
	github: "GitHub",
	gitlab: "GitLab",
	bitbucket: "Bitbucket",
	other: "the host",
};
export const openOnHost = (host: PrHost) => `Open on ${HOST[host]}`;

/** The button that says yes, named by what it does. */
export function actionButton(a: AskAction): string {
	switch (a.kind) {
		case "merge":
			return METHOD[a.method ?? "merge"];
		case "auto_merge_on":
			return `${METHOD[a.method ?? "merge"]} when ready`;
		case "auto_merge_off":
			return "Turn off auto-merge";
		case "mark_ready":
			return "Mark ready";
		case "open_pr":
			return `Open ${prHostTerms(a.host).short}`;
		case "commit":
			return "Commit";
		case "push":
			return a.force ? "Force push" : "Push";
		case "undo_turn":
			return a.changes?.total
				? `Undo ${counted(a.changes.total, "file")}`
				: "Undo turn";
	}
}

/** The card's heading: the request's own title, else the action in words. */
export function actionHeading(a: AskAction): string {
	if (a.kind === "open_pr") return a.title;
	if (isRequest(a) && a.title) return a.title;
	if (a.kind === "undo_turn" && a.turn) return `Turn ${a.turn}`;
	if (a.kind === "commit" && a.message) return a.message;
	if (a.kind === "push")
		return `${actionButton(a)} ${a.commits ? counted(a.commits, "commit") : "commits"}`;
	return askActionTitle(a);
}

/** How the checks stand: green only when none failed and none still runs; null with no checks to speak of. */
export function checksState(
	c: AskActionChecks | undefined,
): "failing" | "running" | "passing" | null {
	if (!c?.total) return null;
	if (c.failed > 0) return "failing";
	return c.running > 0 ? "running" : "passing";
}

/** The count beside the mark: failed, finished of all, or passed when the host's checks were all kept. */
export function checksCount(c: AskActionChecks): string | null {
	switch (checksState(c)) {
		case "failing":
			return String(c.failed);
		case "running":
			return `${c.total - c.running}/${c.total}`;
		case "passing":
			return c.passed ? String(c.passed) : null;
		default:
			return null;
	}
}

/** Finished checks in words. A skipped one is not a pass, and some hosts never said which passed. */
export function checksDone(c: AskActionChecks, checks: string): string {
	if (!c.passed) return `no ${checks} failed`;
	return c.passed === c.total
		? `${checks} passed`
		: `${c.passed} of ${c.total} ${checks} passed`;
}

/** Merging while a check fails, or pushing over what others hold: the actions drawn as a danger. */
export const isRisky = (a: AskAction) =>
	(a.kind === "merge" && (a.checks?.failed ?? 0) > 0) ||
	(a.kind === "push" && !!a.force);
