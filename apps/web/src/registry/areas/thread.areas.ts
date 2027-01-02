// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const thread = define.area({
	id: "thread",
	label: "Threads: the list, a thread's transcript and its run",
	roots: [
		"apps/web/src/routes/_authenticated/threads",
		"apps/web/src/routes/_authenticated/new.tsx",
		"apps/web/src/components/thread",
		"apps/web/src/components/run-workspace",
		"apps/web/src/components/run",
		"apps/web/src/components/ai",
		"apps/runtime/src/threads",
		"apps/runtime/src/automation/wakes",
		"apps/runtime/src/projects/run-workspaces",
	],
});

export const box = define.area({
	id: "thread/box",
	label: "The details box: where a thread works, its code and its agent",
	roots: ["apps/web/src/components/thread/box"],
});

export const composer = define.area({
	id: "thread/composer",
	label: "The composer: drafts, chips, the agent and model picker",
	roots: [
		"apps/web/src/components/thread/composer",
		"apps/runtime/src/threads/composer",
	],
});

export const panel = define.area({
	id: "thread/panel",
	label: "A thread's side panel: details, panes and their menus",
	roots: ["apps/web/src/components/thread/panel"],
});

export const pr = define.area({
	id: "thread/panel/pr",
	label: "The pull request pane: its files, checks, fixes and subscriptions",
	roots: [
		"apps/web/src/components/thread/panel/PrFiles.tsx",
		"apps/web/src/components/thread/panel/PrSubscriptions.tsx",
		"apps/web/src/components/thread/panel/PrView.tsx",
		"apps/web/src/components/thread/panel/PullRequests.tsx",
		"apps/web/src/components/thread/panel/ReviewReply.tsx",
		"apps/web/src/components/thread/panel/FixDialogs.tsx",
		"apps/web/src/components/thread/panel/CheckFullLog.tsx",
		"apps/web/src/components/thread/panel/pr-fix.ts",
		"apps/web/src/components/thread/panel/pr.actions.ts",
		"apps/web/src/components/thread/panel/pr.blocks.ts",
		"apps/web/src/components/thread/panel/pr.surface.ts",
	],
});

export const browser = define.area({
	id: "thread/panel/browser",
	label: "The browser pane",
	roots: [
		"apps/web/src/components/thread/panel/HostBrowserPane.tsx",
		"apps/web/src/components/thread/panel/thread-browser.ts",
		"apps/web/src/components/thread/BrowserMark.tsx",
		"apps/web/src/components/run/BrowserGuestLayer.tsx",
		"apps/web/src/lib/guest-slots.ts",
		"apps/web/src/components/thread/panel/browser.actions.ts",
		"apps/web/src/components/thread/panel/browser.surface.ts",
		"apps/runtime/src/host/browser",
	],
});

export const diff = define.area({
	id: "thread/diff",
	label: "The diff panes and the git state",
	roots: [
		"apps/web/src/components/thread/diff",
		"apps/web/src/components/thread/git",
	],
});

export const terminal = define.area({
	id: "thread/terminal",
	label: "The terminal panel",
	roots: [
		"apps/web/src/components/terminal",
		"apps/runtime/src/transport/terminal",
	],
});
