// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const prChip = defineSurface({
	id: "pr.chip",
	label: "Change request actions",
	menus: {
		context: [
			"pr.openPanel",
			"pr.fixChecks",
			"pr.fixComments",
			"pr.draftFix",
			"pr.editFix",
			"pr.openHost",
			"pr.watch",
			"-",
			"pr.copyLink",
			"pr.refresh",
		],
	},
	states: { default: "pr-row", phone: "pr-status-lines" },
	marks: ["changeRequest"],
	data: [
		"threads.pullRequests",
		"threads.refreshPullRequests",
		"threads.watchPullRequest",
		"threads.unwatchPullRequest",
		"src/lib/api/hooks/use-thread-pull-requests.ts#usePanelPullRequests",
	],
	words: { status: ["failed", "question", "done", "idle", "settled"] },
	why: {
		line: "The thread's pull request sits in its header with what is not passing, and one menu offers its next step wherever the request shows.",
		issue: 1176,
	},
	tests: ["src/components/thread/ThreadPrChip.test.tsx"],
});

/** A review thread: reply and resolution are independent. */
export const reviewRow = defineSurface({
	id: "pr.review",
	object: "review",
	label: "Review thread actions",
	menus: {
		context: [
			"review.reply",
			"review.resolve",
			"review.fixThread",
			"review.draftFix",
			"review.editFix",
			"-",
			"review.openHost",
		],
	},
	states: { default: "pr-reviews", phone: "pr-reviews" },
	marks: ["review"],
	data: [
		"threads.pullRequests",
		"threads.prReviewReply",
		"threads.prReviewResolve",
		"threads.fixPreview",
		"threads.fixStart",
	],
	words: {},
	why: {
		line: "A review thread on the pull request can be answered, resolved or handed to a new thread to fix, each on its own.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/PullRequests.test.tsx",
		"src/components/thread/panel/ReviewReply.test.tsx",
		"e2e/sim/thread-panel-a.spec.ts",
	],
});

export const checkRow = defineSurface({
	id: "check.row",
	label: "Check actions",
	menus: {
		context: [
			"check.toggleLog",
			"check.fullLog",
			"check.fixThread",
			"check.draftFix",
			"check.editFix",
			"check.rerun",
			"-",
			"check.openLog",
		],
	},
	states: { default: "pr-checks-tail", phone: "mr-pipeline" },
	marks: ["changeRequest"],
	data: [
		"threads.pullRequests",
		"threads.prCheckLog",
		"threads.prCheckLogFull",
		"threads.prCheckRerun",
		"src/lib/api/hooks/use-fix-thread.ts#useRerunCheck",
	],
	words: {},
	why: {
		line: "Each check on the pull request shows its state, opens its log in place and offers to rerun it or start a thread that fixes it.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/PrView.test.tsx",
		"src/components/thread/panel/PullRequests.test.tsx",
		"e2e/sim/thread-panel-a.spec.ts",
	],
});
