// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A sidebar row: ⋯ on hover or focus, and right-click, with the same rows (sheet §1). */
export const threadRow = defineSurface({
	id: "thread.row",
	label: "Thread actions",
	menus: {
		context: [
			"thread.rename",
			"thread.nameAgain",
			"thread.pin",
			"thread.promote",
			"-",
			"thread.fork",
			"thread.aside",
			"thread.worktree",
			"thread.schedule",
			"-",
			"thread.link",
			"thread.transcript",
			"-",
			"thread.projectSettings",
			"-",
			"thread.settle",
			"thread.unsettle",
			"thread.archive",
		],
		more: [
			"thread.rename",
			"thread.nameAgain",
			"thread.pin",
			"thread.promote",
			"-",
			"thread.fork",
			"thread.aside",
			"thread.worktree",
			"thread.schedule",
			"-",
			"thread.link",
			"thread.transcript",
			"-",
			"thread.projectSettings",
			"-",
			"thread.settle",
			"thread.unsettle",
			"thread.archive",
		],
	},
	states: { default: "thread-menu", phone: "thread-list-started" },
	marks: [
		"status",
		"place",
		"agent",
		"startedBy",
		"reason",
		"branch",
		"gitState",
		"changeRequest",
		"commits",
	],
	data: [
		"threads.feed",
		"threads.promote",
		"src/components/shell/ThreadMenu.tsx#useThreadCtx",
	],
	words: {
		marks: ["status", "agent", "startedBy", "reason", "changeRequest"],
	},
	why: {
		line: "Every thread is its own row: what it needs, who started it, and how many threads its agent has running.",
		issue: 1101,
	},
	tests: [
		"src/registry/threads-flat.guard.test.tsx",
		"src/components/shell/ThreadMenu.row.test.tsx",
	],
});

/** The thread page's header ⋯: a phone folds the header's own controls in first, then the row's full set with the same keys (sheet §2, #1101 bar 20.1). */
export const threadHeader = defineSurface({
	id: "thread.header",
	label: "Thread actions",
	menus: {
		more: [
			"thread.find",
			"thread.pr",
			"thread.details",
			"thread.changes",
			"thread.files",
			"thread.browser",
			"thread.kind",
			"-",
			"thread.notify",
			"thread.mute",
			"-",
			"thread.rename",
			"thread.nameAgain",
			"thread.pin",
			"thread.promote",
			"-",
			"thread.fork",
			"thread.aside",
			"thread.worktree",
			"thread.schedule",
			"-",
			"thread.link",
			"thread.transcript",
			"-",
			"thread.projectSettings",
			"-",
			"thread.settle",
			"thread.unsettle",
			"thread.archive",
		],
	},
	states: { default: "thread-header-menu", phone: "thread-header-menu" },
	marks: ["status"],
	data: [
		"threads.feed",
		"src/lib/api/hooks/use-threads-orpc.ts#useFeedRow",
		"src/components/shell/ThreadMenu.tsx#useThreadCtx",
	],
	words: {},
	why: {
		line: "The thread page's ⋯ menu holds the page's own controls and the same thread actions as the sidebar row.",
		issue: 1101,
	},
	tests: [
		"src/lib/shortcuts-thread.test.ts",
		"src/registry/bar-static.test.ts",
	],
});

/** A thread in the Ctrl K palette: Alt+Enter lists these. */
export const threadResult = defineSurface({
	id: "thread.result",
	label: "Thread actions",
	menus: {
		more: [
			"thread.open",
			"thread.panel",
			"thread.settle",
			"thread.transcript",
			"thread.link",
			"thread.pin",
			"thread.archive",
		],
	},
	states: { default: "thread-result-menu", phone: "thread-result-menu" },
	marks: ["status"],
});
