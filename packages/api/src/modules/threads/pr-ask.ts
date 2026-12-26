// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ASK_ACTION_FAILING_MAX,
	type AskAction,
	type PrFile,
	type PrFiles,
	type PrFinishInput,
	type PullRequest,
} from "@prismalens/contracts";
import { askChanges } from "../asks/ask-changes.js";

/** How long a card waits for each thing it would show; it opens without what is not there by then. */
export const FACTS_MS = 5_000;

/** GitLab's file counts come from the diff, so one it left out reads as no lines changed. */
const uncounted = (pr: PullRequest, f: PrFile) =>
	pr.host !== "github" && f.patch === null && !f.additions && !f.deletions;

function changesOf(pr: PullRequest, { files, truncated }: PrFiles) {
	return askChanges(
		files.map((f) =>
			uncounted(pr, f) ? { path: f.path, additions: null, deletions: null } : f,
		),
		{ whole: !truncated, counted: !files.some((f) => uncounted(pr, f)) },
	);
}

function checksOf({ checks, checkRuns = [] }: PullRequest) {
	const named = (state: string) => checkRuns.filter((r) => r.state === state);
	return {
		total: checks.total,
		failed: checks.failed,
		running: checks.pending,
		// Only the kept runs tell a pass from a skipped or neutral one.
		...(checkRuns.length === checks.total
			? { passed: named("passing").length }
			: {}),
		failing: named("failing")
			.slice(0, ASK_ACTION_FAILING_MAX)
			.map((r) => r.name),
	};
}

/**
 * Finishing a pull request, as its card shows it. `live`: the host answered just now; checks and
 * reviews change on their own, so an older answer is left out. The rest belongs to one commit.
 */
export function finishAction(
	pr: PullRequest,
	input: Pick<PrFinishInput, "action" | "headSha" | "baseRef"> &
		Partial<Pick<PrFinishInput, "method">>,
	{ live, files }: { live: boolean; files: PrFiles | null },
): AskAction {
	const same = pr.headSha === input.headSha;
	const facts = {
		host: pr.host,
		repository: pr.repo,
		repositoryUrl: new URL(`/${pr.repo}`, pr.url).href,
		number: pr.number,
		url: pr.url,
		...(pr.title ? { title: pr.title } : {}),
		...(pr.headRef ? { head: pr.headRef } : {}),
		...(input.baseRef ? { base: input.baseRef } : {}),
		...(same && pr.commits !== undefined ? { commits: pr.commits } : {}),
		...(same && files && !files.unavailable && files.headSha === input.headSha
			? { changes: changesOf(pr, files) }
			: {}),
		...(live && same && pr.complete && pr.checks.state !== "unknown"
			? { checks: checksOf(pr) }
			: {}),
		...(live && pr.reviewers
			? {
					reviews: pr.reviewers.map(({ login, state }) => ({ login, state })),
				}
			: {}),
	};
	const method = input.method ? { method: input.method } : {};
	switch (input.action) {
		case "merge":
			return { kind: "merge", ...facts, ...method };
		case "enable":
			return { kind: "auto_merge_on", ...facts, ...method };
		case "disable":
			return { kind: "auto_merge_off", ...facts };
		case "ready":
			return { kind: "mark_ready", ...facts };
	}
}
