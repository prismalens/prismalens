// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** The details card: right-click and the palette list its one git action and its openers. */
export const threadDetails = defineSurface({
	id: "thread.details",
	object: "details",
	label: "Details actions",
	menus: {
		context: [
			"details.update",
			"details.compare",
			"details.publish",
			"details.commit",
			"details.createBranch",
			"details.push",
			"details.createPr",
			"details.fixChecks",
			"details.editChecks",

			"details.resolveConflicts",
			"details.restoreBranch",
			"details.branchAndPush",
			"details.reread",
			"details.markReady",
			"details.viewPr",
			"-",
			"details.openFolder",
			"details.openTerminal",
		],
		/** The folder button's chevron: every opener, the default ticked (#1176). */
		more: [
			"details.openIn.vscode",
			"details.openIn.cursor",
			"details.openIn.zed",
			"details.openIn.jetbrains",
			"details.openIn.sublime",
			"details.openIn.system",
			"-",
			"details.openTerminal",
			"-",
			"details.ownerDefault",
		],
	},
	states: {
		default: "details-full",
		phone: "details-full",
		actions: "details-actions",
		started: "details-started",
	},
	marks: [
		"status",
		"agent",
		"branch",
		"changeRequest",
		"startedBy",
		"gitState",
	],
	data: [
		"threads.gitAction",
		"threads.pullRequests",
		"threadTree.links",
		"settings.editors.list",
		"settings.threadContext.get",
		"settings.threadContext.update",
		"runWorkspaces.openInEditor",
		"src/components/thread/panel/use-details-card.tsx#useDetailsCard",
	],
	words: {
		status: ["working", "done", "failed", "interrupted"],
		marks: ["status", "agent", "branch", "startedBy", "review", "merge"],
		conditions: ["git.conflict", "git.force-push", "git.branch-deleted"],
	},
	why: {
		line: "The details card shows what the thread is about, its branch and pull request, and offers the one next git step and the folder openers.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/DetailsActions.test.tsx",
		"src/components/thread/panel/DetailsActions.git.test.tsx",
		"src/components/thread/panel/DetailsActions.openWith.test.tsx",
		"src/components/thread/panel/DetailsStarted.test.tsx",
		"src/components/thread/panel/use-details-card.test.tsx",
		"e2e/sim/thread-panel-a.spec.ts",
		"e2e/sim/thread-panel-b.spec.ts",
	],
});
