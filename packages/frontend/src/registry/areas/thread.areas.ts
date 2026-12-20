// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const thread = define.area({
	id: "thread",
	label: "Threads: the list, a thread's transcript and its run",
	roots: [
		"packages/frontend/src/routes/_authenticated/threads",
		"packages/frontend/src/routes/_authenticated/new.tsx",
		"packages/frontend/src/components/thread",
		"packages/frontend/src/components/run-workspace",
		"packages/api/src/modules/threads",
		"packages/api/src/modules/thread-tree",
		"packages/api/src/modules/wakes",
		"packages/api/src/modules/asks",
		"packages/api/src/modules/run-workspaces",
		"packages/api/src/modules/references",
		"packages/api/src/modules/images",
	],
});

export const composer = define.area({
	id: "thread/composer",
	label: "The composer: drafts, chips, the agent and model picker",
	roots: [
		"packages/frontend/src/components/thread/composer",
		"packages/api/src/modules/composer",
	],
});

export const panel = define.area({
	id: "thread/panel",
	label: "A thread's side panel: details, panes and their menus",
	roots: ["packages/frontend/src/components/thread/panel"],
});

export const pr = define.area({
	id: "thread/panel/pr",
	label: "The pull request pane: its files, checks, fixes and subscriptions",
	roots: [
		"packages/frontend/src/components/thread/panel/PrFiles.tsx",
		"packages/frontend/src/components/thread/panel/PrSubscriptions.tsx",
		"packages/frontend/src/components/thread/panel/PrView.tsx",
		"packages/frontend/src/components/thread/panel/PullRequests.tsx",
		"packages/frontend/src/components/thread/panel/ReviewReply.tsx",
		"packages/frontend/src/components/thread/panel/FixDialogs.tsx",
		"packages/frontend/src/components/thread/panel/CheckFullLog.tsx",
		"packages/frontend/src/components/thread/panel/pr-fix.ts",
		"packages/frontend/src/components/thread/panel/pr.actions.ts",
		"packages/frontend/src/components/thread/panel/pr.blocks.ts",
		"packages/frontend/src/components/thread/panel/pr.surface.ts",
	],
});

export const browser = define.area({
	id: "thread/panel/browser",
	label: "The browser pane",
	roots: [
		"packages/frontend/src/components/thread/panel/HostBrowserPane.tsx",
		"packages/frontend/src/components/thread/panel/thread-browser.ts",
		"packages/frontend/src/components/thread/BrowserMark.tsx",
		"packages/frontend/src/components/run/BrowserGuestLayer.tsx",
		"packages/frontend/src/lib/guest-slots.ts",
		"packages/frontend/src/components/thread/panel/browser.actions.ts",
		"packages/frontend/src/components/thread/panel/browser.surface.ts",
		"packages/api/src/modules/browser",
	],
});

export const diff = define.area({
	id: "thread/diff",
	label: "The diff panes and the git state",
	roots: [
		"packages/frontend/src/components/thread/diff",
		"packages/frontend/src/components/thread/git",
		"packages/api/src/modules/changes",
	],
});

export const terminal = define.area({
	id: "thread/terminal",
	label: "The terminal panel",
	roots: [
		"packages/frontend/src/components/terminal",
		"packages/api/src/modules/terminal",
	],
});
