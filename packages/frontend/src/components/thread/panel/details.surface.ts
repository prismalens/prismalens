// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** The details box's place, branch and changes: right-click and the palette list its Git steps and openers. */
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
		actions: "details-steps",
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
		"threads.cron",
		"threadTree.links",
		"threadTree.revokeAllowance",
		"usage.limits",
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
		line: "The details box shows where a thread works, its code and its agent, and each row offers the step that fits its state.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/DetailsActions.test.tsx",
		"src/components/thread/box/DetailsBox.test.tsx",
		"src/components/thread/box/BoxGit.test.tsx",
		"src/components/thread/panel/DetailsActions.openWith.test.tsx",
		"src/components/thread/panel/DetailsStarted.test.tsx",
		"src/components/thread/panel/use-details-card.test.tsx",
		"e2e/sim/thread-panel-a.spec.ts",
		"e2e/sim/thread-panel-b.spec.ts",
	],
});
