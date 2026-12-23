// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Pull requests a thread found (#1024, surface D): from the agent's text, the
 * workspace branch, or a URL the user pasted. State comes from the git host.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { PR_TONES } from "./pull-request-values.js";

export { PR_TONES };

export const PR_STATES = [
	"open",
	"draft",
	"merged",
	"closed",
	"unknown",
] as const;
export const PrStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(PR_STATES),
);
export type PrState = z.infer<typeof PrStateSchema>;

export const PR_REVIEWS = [
	"approved",
	"changes_requested",
	"review_required",
	"none",
	"unknown",
] as const;
export const PrReviewSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(PR_REVIEWS),
);
export type PrReview = z.infer<typeof PrReviewSchema>;

export const PR_CHECK_STATES = [
	"passing",
	"failing",
	"pending",
	"none",
	"unknown",
] as const;
export const PrChecksSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: z.enum(PR_CHECK_STATES),
		total: z.number().int().nonnegative(),
		failed: z.number().int().nonnegative(),
		pending: z.number().int().nonnegative(),
		waiting: z.number().int().nonnegative().optional(),
		skipped: z.number().int().nonnegative().optional(),
		cancelled: z.number().int().nonnegative().optional(),
	}),
);
export type PrChecks = z.infer<typeof PrChecksSchema>;

/** One pushed PR change as marks, so the transcript draws it without parsing its sentence (#1101). */
export const PrStatusMarkSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.enum(["check", "review", "comment", "conflict", "end"]),
		state: z
			.enum([
				"failing",
				"passing",
				"approved",
				"changes_requested",
				"commented",
				"merged",
				"closed",
			])
			.optional(),
		/** The head a check ran on. */
		sha: z.string().max(64).optional(),
		/** A check's name or a reviewer's login. */
		name: z.string().max(200).optional(),
	}),
);
export type PrStatusMark = z.infer<typeof PrStatusMarkSchema>;

export const PR_SOURCES = ["agent", "branch", "user"] as const;
export const PrSourceSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(PR_SOURCES),
);
export type PrSource = z.infer<typeof PrSourceSchema>;

export const PrToneSchema = /* @__PURE__ */ lazySchema(() => z.enum(PR_TONES));
export type PrTone = z.infer<typeof PrToneSchema>;

/** The one design token each tone paints with: the glyph, the panel section, links and search rows. */
export const PR_TONE_TOKEN: Record<
	PrTone,
	"success" | "info" | "neutral" | "warning" | "danger" | "done" | "muted"
> = {
	ready: "success",
	open: "info",
	draft: "neutral",
	attention: "warning",
	failing: "danger",
	merged: "done",
	closed: "muted",
	unknown: "neutral",
};

/**
 * The host's image URL as stored, or the signed `/api/images/{key}` path a
 * read serves instead: the UI loads host images only through the proxy (#1024).
 */
const HostImageUrlSchema = /* @__PURE__ */ lazySchema(() =>
	z.union([
		z.string().url().max(2000),
		z
			.string()
			.max(4096)
			.regex(/^\/api\/images\/[\w-]+\.[\w-]+$/),
	]),
);

export const PrPersonSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		login: z.string().max(200),
		avatarUrl: HostImageUrlSchema.optional(),
	}),
);
export type PrPerson = z.infer<typeof PrPersonSchema>;

export const PrReviewerSchema = /* @__PURE__ */ lazySchema(() =>
	PrPersonSchema.extend({
		state: z.enum(["approved", "changes_requested", "commented", "requested"]),
	}),
);
export type PrReviewer = z.infer<typeof PrReviewerSchema>;

export const PrCheckRunSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string().max(300),
		state: z.enum(["passing", "failing", "pending", "neutral"]),
		appName: z.string().max(200).optional(),
		appAvatarUrl: HostImageUrlSchema.optional(),
		/** The host's id for this execution; a same-SHA rerun gets a new one. */
		id: z.string().max(100).optional(),
		/** With the name, the logical check; absent for a commit status context. */
		appId: z.string().max(100).optional(),
		headSha: z.string().max(64).optional(),
		/** The check's log or details page. */
		url: z.string().url().max(2000).optional(),
		/** False when the host merges without it: an optional check, a job allowed to fail. */
		required: z.boolean().optional(),
		/** Stopped before it finished; `state` stays failing (#1176). */
		cancelled: z.boolean().optional(),
		skipped: z.boolean().optional(),
		waitingForUser: z.boolean().optional(),
		cancellationReason: z.string().max(300).optional(),
		/** The host would run it again now (#1176 D9). */
		rerunnable: z.boolean().optional(),
		/** The workflow run, check suite or pipeline it belongs to. */
		group: z.string().max(100).optional(),
	}),
);
export type PrCheckRun = z.infer<typeof PrCheckRunSchema>;
/** Non-failing check runs kept per PR; the summary counts still cover all of them. */
export const PR_CHECK_RUNS_MAX = 50;
/** Failing check runs kept per PR, beside every pending one (#1176 D2). */
export const PR_FAILING_RUNS_MAX = 200;

/** Whether the host would merge it now, beyond conflicts (#1101 category 15). */
export const PR_MERGE_STATES = [
	"clean",
	"blocked",
	"behind",
	"conflicts",
	"unstable",
	"draft",
	"unknown",
] as const;
export const PrMergeStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(PR_MERGE_STATES),
);
export type PrMergeState = z.infer<typeof PrMergeStateSchema>;

/** One review conversation anchored to a line (#1101 category 15). */
export const PrReviewThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().max(200),
		path: z.string().max(1000),
		/** null on a thread whose line the newer commits removed. */
		line: z.number().int().positive().nullable(),
		author: z.string().max(200),
		resolved: z.boolean(),
		canResolve: z.boolean().optional(),
		/** The diff moved on since the comment. */
		outdated: z.boolean(),
		excerpt: z.string().max(600),
		replies: z.number().int().nonnegative(),
		url: z.string().url().max(2000).optional(),
		/** The newest reply, so the row shows the conversation's end (#1101 category 15). */
		last: z
			.object({
				author: z.string().max(200),
				excerpt: z.string().max(600),
				url: z.string().url().max(2000).optional(),
			})
			.optional(),
	}),
);
export type PrReviewThread = z.infer<typeof PrReviewThreadSchema>;
export const PR_REVIEW_THREADS_MAX = 50;

/** A check's log tail, read when asked and kept per head commit (#1101 category 15). */
export const PrCheckLogSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		runId: z.string().max(100),
		headSha: z.string().max(64).nullable(),
		/** The step that failed, when the host names steps. */
		step: z.string().max(300).nullable(),
		lines: z.array(z.string().max(400)).max(60),
		/** Why there is no tail, in plain words; null when `lines` holds it. */
		unavailable: z.string().max(300).nullable(),
		fetchedAt: z.string().datetime(),
	}),
);
export type PrCheckLog = z.infer<typeof PrCheckLogSchema>;

/** A check's whole log, read in place rather than on the host (#1101 parity); never stored. */
export const PrCheckFullLogSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		runId: z.string().max(100),
		step: z.string().max(300).nullable(),
		lines: z.array(z.string().max(2000)).max(10_000),
		/** The log ran past what PrismaLens reads; `lines` holds its end. */
		truncated: z.boolean(),
		unavailable: z.string().max(300).nullable(),
		fetchedAt: z.string().datetime(),
	}),
);
export type PrCheckFullLog = z.infer<typeof PrCheckFullLogSchema>;
export const PR_CHECK_LOGS_MAX = 10;

export const PrRerunEntrySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		confirmKey: z.string().uuid(),
		runId: z.string().max(100),
		ident: z.string().max(512),
		at: z.string().datetime(),
		state: z.enum(["sending", "ok", "failed"]),
	}),
);
export type PrRerunEntry = z.infer<typeof PrRerunEntrySchema>;

/** Who and what the host shows beside a PR, stored as one JSON column. */
export const PrDetailSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		author: PrPersonSchema.optional(),
		reviewers: z.array(PrReviewerSchema).max(50).optional(),
		checkRuns: z
			.array(PrCheckRunSchema)
			.max(PR_FAILING_RUNS_MAX + PR_CHECK_RUNS_MAX)
			.optional(),
		/** The branch pair: the PR's head merges into its base. */
		headRef: z.string().max(300).optional(),
		baseRef: z.string().max(300).optional(),
		/** The repository the head branch lives in, as the host names it (#1176 D4). */
		headRepo: z.string().max(300).optional(),
		mergeState: PrMergeStateSchema.optional(),
		hostReason: z.string().max(300).optional(),
		mergeMethods: z
			.array(z.enum(["merge", "squash", "rebase"]))
			.max(3)
			.optional(),
		autoMerge: z.boolean().optional(),
		canMerge: z.boolean().optional(),
		canAutoMerge: z.boolean().optional(),
		canReady: z.boolean().optional(),
		nodeId: z.string().max(300).optional(),
		openedHere: z.boolean().optional(),
		settlePending: z.boolean().optional(),
		finishReceipts: z
			.object({
				key: z.string(),
				signature: z.string(),
				confirmed: z.boolean(),
				stateOnly: z.boolean().optional(),
			})
			.array()
			.optional(),
		complete: z.boolean().optional(),
		stale: z.boolean().optional(),
		account: z.string().max(200).optional(),
		reviewThreads: z
			.array(PrReviewThreadSchema)
			.max(PR_REVIEW_THREADS_MAX)
			.optional(),
		/** Why review threads could not be read; absent when they were. */
		reviewThreadsNote: z.string().max(300).optional(),
		reviewsTruncated: z.boolean().optional(),
		checkLogs: z.array(PrCheckLogSchema).max(PR_CHECK_LOGS_MAX).optional(),
		/** Comments a person posted from PrismaLens, by activity id: the watch never reports them. */
		own: z
			.array(z.object({ source: z.string().max(40), id: z.number().int() }))
			.max(200)
			.optional(),
		/** Re-runs asked from PrismaLens, by confirm key, so a retry never posts twice (#1176 D9). */
		reruns: z.array(PrRerunEntrySchema).max(20).optional(),
	}),
);
export type PrDetail = z.infer<typeof PrDetailSchema>;

export const PR_HOSTS = ["github", "gitlab", "bitbucket", "other"] as const;
export const PrHostSchema = /* @__PURE__ */ lazySchema(() => z.enum(PR_HOSTS));
export type PrHost = z.infer<typeof PrHostSchema>;

/** A git host's own words for its change requests and their CI, lower case (#1122). */
export const PrHostTermsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** `pull request`, `merge request`. */
		changeRequest: z.string(),
		/** `PR`, `MR`. */
		short: z.string(),
		/** What a number is written after: `#12`, `!12`. */
		numberPrefix: z.string(),
		/** One CI result: `check`, `job`. */
		check: z.string(),
		checks: z.string(),
		/** The CI view as a whole: `checks`, `pipeline`. */
		ci: z.string(),
	}),
);
export type PrHostTerms = z.infer<typeof PrHostTermsSchema>;

/** What a host's adapter can do beyond reading, as data, so the UI never guesses by host kind (#1122). */
export const PrHostCapabilitiesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Runs one check or job again. */
		rerunCheck: z.boolean(),
		resolveReview: z.boolean().optional(),
		reply: z.boolean().optional(),
	}),
);
export type PrHostCapabilities = z.infer<typeof PrHostCapabilitiesSchema>;

/**
 * A PR's subscriptions as one watch (#1024 surface F, #1179): `watching` while one is active,
 * `waiting` with events held for the agent, `disconnected` on a failing host, `stopped` keeps why.
 */
export const PR_WATCH_STATES = [
	"watching",
	"waiting",
	"disconnected",
	"expired",
	"stopped",
] as const;
export const PrWatchStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(PR_WATCH_STATES),
);
export type PrWatchState = z.infer<typeof PrWatchStateSchema>;

export const PrWatchSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: PrWatchStateSchema,
		/** Why it is disconnected or stopped, in plain words. */
		reason: z.string().max(300).nullable(),
		since: z.string().datetime(),
		/** When an automatic watch lapses without new thread activity. */
		until: z.string().datetime().nullable(),
		/** Watched because the PR is on the thread's own branch, not by Watch or `pl_pr_watch`. */
		auto: z.boolean(),
	}),
);
export type PrWatch = z.infer<typeof PrWatchSchema>;

export const PullRequestSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		url: z.string().url(),
		host: PrHostSchema,
		repositoryId: z.string().optional(),
		/** What the host's adapter can do; absent from an older server. */
		can: PrHostCapabilitiesSchema.optional(),
		/** `owner/repo` (GitLab: the full project path). */
		repo: z.string(),
		number: z.number().int().positive(),
		title: z.string().nullable(),
		state: PrStateSchema,
		review: PrReviewSchema,
		checks: PrChecksSchema,
		/** null while the host has not worked it out. */
		conflicts: z.boolean().nullable(),
		tone: PrToneSchema,
		source: PrSourceSchema,
		/** null until the host answered once. */
		fetchedAt: z.string().nullable(),
		/** The head commit the host last reported. */
		headSha: z.string().nullable().optional(),
		/** null when the thread does not watch this PR. */
		watch: PrWatchSchema.nullable().optional(),
		...PrDetailSchema.shape,
	}),
);
export type PullRequest = z.infer<typeof PullRequestSchema>;

export type PrToneInput = Pick<
	PullRequest,
	| "state"
	| "review"
	| "checks"
	| "conflicts"
	| "mergeState"
	| "complete"
	| "headSha"
	| "stale"
>;

/**
 * One tone per PR (#1024 item 16). A failed check outranks everything an open
 * PR can show; ready needs passing or no checks, approval or no review asked, and no conflicts.
 */
export function prTone(pr: PrToneInput): PrTone {
	switch (pr.state) {
		case "merged":
		case "closed":
		case "draft":
		case "unknown":
			return pr.state;
	}
	if (pr.checks.state === "failing") return "failing";
	if (
		pr.review === "changes_requested" ||
		pr.conflicts === true ||
		pr.mergeState === "blocked" ||
		pr.mergeState === "behind" ||
		pr.mergeState === "conflicts" ||
		pr.checks.state === "pending"
	)
		return "attention";
	if (
		(pr.checks.state === "passing" || pr.checks.state === "none") &&
		(pr.review === "approved" || pr.review === "none") &&
		pr.conflicts === false &&
		pr.complete !== false &&
		!pr.stale &&
		pr.headSha !== null &&
		(pr.mergeState === undefined || pr.mergeState === "clean")
	)
		return "ready";
	return "open";
}

export const NO_CHECKS: PrChecks = {
	state: "none",
	total: 0,
	failed: 0,
	pending: 0,
};

export const ThreadPullRequestsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		pullRequests: z.array(PullRequestSchema),
		/** Settings → Pull requests → "Follow pull requests"; off means no host is called. */
		statusEnabled: z.boolean(),
	}),
);
export type ThreadPullRequests = z.infer<typeof ThreadPullRequestsSchema>;

export const LinkPullRequestSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		url: z.string().trim().url().max(2000),
	}),
);

export const UnlinkPullRequestSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		prId: z.string().uuid(),
	}),
);

/** Watch or Stop watching one of the thread's PRs. */
export const WatchPullRequestSchema = /* @__PURE__ */ lazySchema(
	() => UnlinkPullRequestSchema,
);

/** One check's log tail on one of the thread's PRs. */
export const PrCheckLogInputSchema = /* @__PURE__ */ lazySchema(() =>
	UnlinkPullRequestSchema.extend({
		runId: z.string().min(1).max(100),
	}),
);

/**
 * A person's reply to one review thread, posted on the code host as them (#1101 category 15).
 * `clientKey` is the draft's own key: a second press or a retry with it never posts twice.
 */
export const PrReviewReplyInputSchema = /* @__PURE__ */ lazySchema(() =>
	UnlinkPullRequestSchema.extend({
		threadId: z.string().min(1).max(200),
		account: z.string().max(200).optional(),
		body: z.string().trim().min(1).max(20_000),
		clientKey: z.string().min(8).max(100),
	}),
);
export type PrReviewReplyInput = z.infer<typeof PrReviewReplyInputSchema>;

/** Why the host took no reply: the closed set the panel words (`PR_REPLY_FAILURES`). */
export const PR_REPLY_FAILURES = [
	"scope",
	"locked",
	"rejected",
	"unreachable",
] as const;
export type PrReplyFailure = (typeof PR_REPLY_FAILURES)[number];

export const PrReviewReplySchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("ok", [
		z.object({
			ok: z.literal(true),
			thread: PrReviewThreadSchema,
			/** The posted comment's page on the host, when it gave one. */
			url: z.string().url().max(2000).optional(),
		}),
		z.object({
			ok: z.literal(false),
			failure: z.enum(PR_REPLY_FAILURES),
			/** The host's own words, shown under the panel's notice. */
			message: z.string().max(500),
		}),
	]),
);
export type PrReviewReply = z.infer<typeof PrReviewReplySchema>;

/** The feed row's glyph: number and tone only (#1024 decision 9). */
/** PRs a row lists when its badge is rested on; `count` still says how many there are. */
export const PR_STACK_MAX = 6;
export const ThreadRowPrSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		number: z.number().int().positive(),
		tone: PrToneSchema,
		/** How many change requests the thread has; the row shows the newest and "+N". */
		count: z.number().int().positive().optional(),
		/** For the palette's PR results and preview (#1101 category 19). */
		title: z.string().nullable().optional(),
		checks: PrChecksSchema.optional(),
		/** The thread's PRs newest first, at most PR_STACK_MAX, for the row's PR list (#1020). */
		stack: z
			.array(
				z.object({
					number: z.number().int().positive(),
					tone: PrToneSchema,
					title: z.string().nullable(),
				}),
			)
			.max(PR_STACK_MAX)
			.optional(),
	}),
);
export type ThreadRowPr = z.infer<typeof ThreadRowPrSchema>;

/** An issue or PR found by number or title for the `#` menu (#1024 decision 2), under the same trust rules. */
export const WorkItemSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.enum(["issue", "pull_request"]),
		number: z.number().int().positive(),
		title: z.string(),
		state: z.enum(["open", "draft", "merged", "closed"]),
		/** A PR's tone from what a list answer carries; an issue reads open or closed. */
		tone: PrToneSchema,
		url: z.string().url(),
		author: PrPersonSchema.optional(),
	}),
);
export type WorkItem = z.infer<typeof WorkItemSchema>;
/** Results a work-item search returns at most. */
export const WORK_ITEM_SEARCH_MAX = 20;

export const PrFinishInputSchema = /* @__PURE__ */ lazySchema(() =>
	UnlinkPullRequestSchema.extend({
		account: z.string().min(1).max(200),
		headSha: z.string().min(1).max(100),
		baseRef: z.string().min(1).max(300),
		method: z.enum(["merge", "squash", "rebase"]),
		action: z.enum(["merge", "enable", "disable", "ready"]),
		confirmKey: z.string().uuid(),
	}),
);
export type PrFinishInput = z.infer<typeof PrFinishInputSchema>;
export const PR_FINISH_LABEL: Record<PrFinishInput["action"], string> = {
	merge: "Merge",
	enable: "Enable auto-merge",
	disable: "Disable auto-merge",
	ready: "Ready for review",
};
/** What finishing a pull request would do, in the words the person confirms, here or on an agent's card. */
export function prFinishWords(
	pr: Pick<PullRequest, "repo" | "number">,
	{
		action,
		method,
		headSha,
		baseRef,
		account,
	}: Pick<
		PrFinishInput,
		"action" | "method" | "headSha" | "baseRef" | "account"
	>,
): { title: string; detail: string } {
	const how =
		action === "merge" || action === "enable" ? `Method: ${method}. ` : "";
	const what = {
		merge:
			"The host checks the revision. The target branch can still change before the merge.",
		enable:
			"The host will merge when its requirements pass. The target branch can still change.",
		disable: "The host will stop waiting to merge.",
		ready: "Reviewers can review this change.",
	}[action];
	return {
		title: `${PR_FINISH_LABEL[action]} for ${pr.repo} #${pr.number}`,
		detail: `${headSha.slice(0, 8)} into ${baseRef} as ${account}. ${how}${what}`,
	};
}
export function prFinishActions(
	pr: Pick<
		PullRequest,
		"state" | "review" | "checks" | "headSha" | "conflicts"
	> &
		PrDetail,
): PrFinishInput["action"][] {
	if (!pr.headSha || !pr.baseRef || !pr.account || pr.stale || !pr.complete)
		return [];
	if (pr.state === "draft") return pr.canReady ? ["ready"] : [];
	if (pr.state !== "open" || !pr.canMerge || !pr.mergeMethods?.length)
		return [];
	if (pr.autoMerge) return pr.canAutoMerge ? ["disable"] : [];
	if (
		pr.conflicts !== false ||
		pr.review === "changes_requested" ||
		pr.review === "unknown"
	)
		return [];
	if (
		pr.mergeState === "clean" &&
		pr.review !== "review_required" &&
		["passing", "none"].includes(pr.checks.state)
	)
		return ["merge"];
	return pr.canAutoMerge &&
		pr.autoMerge === false &&
		pr.checks.state === "pending" &&
		["clean", "blocked", "unstable"].includes(pr.mergeState ?? "")
		? ["enable"]
		: [];
}
export const PrFinishResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: z.enum(["confirmed", "uncertain"]),
		stateOnly: z.boolean().optional(),
	}),
);

export type PrFinishResult = z.infer<typeof PrFinishResultSchema>;
/** Re-run one check on the host; `confirmKey` is minted per confirm, so a retry never posts twice (#1176 D9). */
export const PrRerunInputSchema = /* @__PURE__ */ lazySchema(() =>
	UnlinkPullRequestSchema.extend({
		runId: z.string().min(1).max(100),
		confirmKey: z.string().uuid(),
	}),
);
export type PrRerunInput = z.infer<typeof PrRerunInputSchema>;

export const PR_RERUN_FAILURES = [
	...PR_REPLY_FAILURES,
	"off",
	"unsupported",
	"unknown",
] as const;
export type PrRerunFailure = (typeof PR_RERUN_FAILURES)[number];

export const PrRerunResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("ok", [
		z.object({
			ok: z.literal(true),
			at: z.string().datetime(),
			/** This confirm key had already started it; nothing was sent again. */
			already: z.boolean(),
		}),
		z.object({
			ok: z.literal(false),
			failure: z.enum(PR_RERUN_FAILURES),
			message: z.string().max(500),
		}),
	]),
);
export type PrRerunResult = z.infer<typeof PrRerunResultSchema>;

export const PR_FILES_MAX = 300;
export const PR_FILE_PATCH_MAX = 65_536;

/** One file a PR changes, read live from the host and never stored (#1176 D14). */
export const PrFileSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		path: z.string().max(1000),
		previousPath: z.string().max(1000).optional(),
		status: z.enum(["added", "modified", "removed", "renamed", "other"]),
		additions: z.number().int().nonnegative(),
		deletions: z.number().int().nonnegative(),
		/** null when the host sent none or it is over 64 KB. */
		patch: z.string().max(PR_FILE_PATCH_MAX).nullable(),
	}),
);
export type PrFile = z.infer<typeof PrFileSchema>;

export const PrFilesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		headSha: z.string().nullable(),
		files: z.array(PrFileSchema).max(PR_FILES_MAX),
		/** The PR changes more files than PrismaLens reads. */
		truncated: z.boolean(),
		/** Why no files could be read, in plain words; null when they were. */
		unavailable: z.string().max(300).nullable(),
	}),
);
export type PrFiles = z.infer<typeof PrFilesSchema>;
