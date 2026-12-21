// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const childCard = defineSurface({
	id: "child.card",
	label: "Started thread actions",
	menus: { context: ["child.open", "child.copyLink", "child.stop"] },
	states: { default: "thread-cards", phone: "thread-cards" },
	marks: ["status", "startedBy", "pairCap"],
	data: [
		"threadTree.links",
		"investigations.cancel",
		"src/lib/api/hooks/use-thread-tree-orpc.ts#useThreadLinks",
		"src/lib/api/hooks/use-investigations-orpc.ts#useCancelInvestigation",
	],
	words: {
		status: [
			"approval",
			"question",
			"blocked",
			"failed",
			"interrupted",
			"limited",
			"working",
			"waiting",
			"stopped",
			"done",
		],
		marks: ["startedBy", "status"],
	},
	why: {
		line: "A thread an agent started appears in the transcript as one line with its state, so you can open it, copy its link or stop it.",
		issue: 1024,
	},
	tests: ["src/components/investigation/transcript/ThreadCards.test.tsx"],
});
