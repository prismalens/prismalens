// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const prChip = defineSurface({
	id: "pr.chip",
	feature: "pull-requests",
	label: "Change request actions",
	menus: {
		context: [
			"pr.openPanel",
			"pr.fixChecks",
			"pr.fixComments",
			"pr.draftFix",
			"pr.editFix",
			"pr.openHost",
			"-",
			"pr.copyLink",
			"pr.refresh",
		],
	},
	states: { default: "pr-row", phone: "pr-status-lines" },
	marks: ["changeRequest"],
});

/** A review thread: reply and resolution are independent. */
export const reviewRow = defineSurface({
	id: "pr.review",
	feature: "pull-requests",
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
});

export const checkRow = defineSurface({
	id: "check.row",
	feature: "pull-requests",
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
});
