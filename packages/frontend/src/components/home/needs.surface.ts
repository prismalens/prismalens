// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A Home row that needs you: its status's fix is the row's one button; right-click lists every fix. */
export const needsCard = defineSurface({
	id: "needs.card",
	label: "Fix actions",
	menus: {
		context: [
			"needs.answer",
			"needs.updateKey",
			"needs.addCredit",
			"needs.raiseCap",
			"needs.freeSpace",
			"needs.signIn",
			"needs.retryNow",
			"needs.retry",
			"needs.fixChecks",
			"needs.resume",
			"-",
			"needs.open",
		],
	},
	states: { default: "home-needs-fixes", phone: "home-needs-fixes" },
	marks: ["status", "agent", "startedBy"],
	data: [
		"threads.feed",
		"threads.asks",
		"src/components/shell/ThreadList.tsx#useThreadListModel",
	],
	words: {
		status: [
			"approval",
			"question",
			"blocked",
			"failed",
			"interrupted",
			"limited",
		],
		marks: ["status", "agent", "startedBy"],
	},
	why: {
		line: "Where the sidebar's list is off screen, the Needs you badge opens these rows; each carries its status's one fix.",
		issue: 1193,
	},
	tests: [
		"src/components/shell/NeedsList.signin.test.tsx",
		"src/components/shell/NeedsBadge.test.tsx",
	],
});
