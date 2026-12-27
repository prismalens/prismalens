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
	data: [
		"threads.feed",
		"threads.context",
		"threads.start",
		"threadRuns.get",
		"threadRuns.getStatus",
		"threadRuns.openWindow",
		"threadRuns.windowPage",
		"threadRuns.message",
		"threadRuns.cancel",
		"src/lib/api/hooks/use-threads-orpc.ts#useFeedRow",
		"src/lib/api/hooks/use-thread-context-orpc.ts#useThreadContext",
	],
	words: {
		status: [
			"approval",
			"question",
			"limited",
			"blocked",
			"failed",
			"interrupted",
			"working",
			"stopped",
			"done",
			"settled",
		],
	},
	why: {
		line: "A thread is where a person talks to an agent: its transcript, composer and run in one page.",
		issue: 1101,
	},
	tests: [
		"e2e/features/conversation.feature",
		"e2e/features/record.feature",
		"e2e/journeys/context-control.spec.ts",
		"e2e/journeys/follow-up.spec.ts",
		"e2e/journeys/long-thread.spec.ts",
		"e2e/journeys/run-base.spec.ts",
		"e2e/journeys/thread-list.spec.ts",
		"e2e/journeys/thread-watch.spec.ts",
		"src/components/ai/message.test.tsx",
	],
});

export const composer = define.area({
	id: "thread/composer",
	label: "The composer: drafts, chips, the agent and model picker",
	roots: [
		"apps/web/src/components/thread/composer",
		"apps/runtime/src/threads/composer",
	],
	data: [
		"src/lib/api/hooks/use-drafts-orpc.ts#useServerDraft",
		"src/lib/api/hooks/use-drafts-orpc.ts#useSaveDraft",
		"src/lib/api/hooks/use-drafts-orpc.ts#useDeleteDraft",
		"src/lib/api/hooks/use-drafts-orpc.ts#useDraftAttachments",
		"src/lib/api/hooks/use-references-orpc.ts#useReferenceSearch",
		"src/lib/api/hooks/use-references-orpc.ts#useResolveLinks",
		"src/lib/api/hooks/use-references-orpc.ts#useReferenceUse",
		"src/components/thread/composer/citations.tsx#useCitations",
		"threads.statuses",
	],
	words: {
		status: ["question"],
		marks: ["decided", "reach", "delivery"],
		conditions: ["huge.paste"],
	},
	why: {
		line: "One message box for every thread, with a kept draft, chips, a menu for commands, files and references, and docked asks.",
		issue: 1024,
	},
	tests: [
		"src/components/thread/Composer.test.tsx",
		"src/components/thread/Composer.dock-lead.test.tsx",
		"src/components/thread/Composer.effort.test.tsx",
		"src/components/thread/Composer.late-editor.test.tsx",
		"src/components/thread/composer/AskDock.test.tsx",
		"src/components/thread/composer/ComposerMenu.test.tsx",
		"src/components/thread/composer/ContextControl.test.tsx",
		"src/components/thread/composer/QuoteIn.test.tsx",
		"src/components/thread/composer/QuotePopover.test.tsx",
		"src/components/thread/composer/draft-conflict.test.tsx",
		"src/components/thread/composer/draft-store.test.ts",
		"src/components/thread/composer/use-composer-draft.save.test.tsx",
		"e2e/journeys/composer-keys.spec.ts",
		"e2e/journeys/context-control.spec.ts",
		"e2e/journeys/draft-load.spec.ts",
		"e2e/journeys/follow-up.spec.ts",
		"e2e/journeys/home-composer.spec.ts",
	],
});

export const box = define.area({
	id: "thread/box",
	label: "The details box: where a thread works, its code and its agent",
	roots: ["apps/web/src/components/thread/box"],
	data: [
		"threads.cron",
		"threadTree.links",
		"usage.limits",
		"src/components/thread/panel/use-details-card.tsx#useDetailsCard",
	],
	words: { status: ["working", "done", "failed", "stopped"] },
	why: {
		line: "What a thread works on, its code and its agent stand in one place on every thread, beside the conversation.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/box/DetailsBox.test.tsx",
		"src/components/thread/box/BoxGit.test.tsx",
		"src/components/thread/open-box.test.tsx",
		"e2e/journeys/details-box.spec.ts",
	],
});

export const panel = define.area({
	id: "thread/panel",
	label: "A thread's side panel: details, panes and their menus",
	roots: ["apps/web/src/components/thread/panel"],
	data: [
		"threads.gitAction",
		"threadTree.links",
		"settings.editors.list",
		"settings.threadContext.get",
		"runWorkspaces.openInEditor",
		"src/components/thread/panel/use-thread-panes.ts#useThreadPanes",
		"src/components/thread/panel/use-details-card.tsx#useDetailsCard",
	],
	words: { status: ["working", "done", "failed", "interrupted", "idle"] },
	why: {
		line: "A thread's side panel keeps its details, changes, files and browser in tabs beside the transcript.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/ThreadPanel.test.tsx",
		"src/components/thread/panel/use-thread-panes.test.tsx",
		"src/components/thread/panel/panel-model.test.ts",
		"src/components/thread/panel/use-details-card.test.tsx",
		"src/components/thread/panel/DetailsActions.test.tsx",
		"e2e/journeys/panel-shell.spec.ts",
		"e2e/sim/thread-panel-b.spec.ts",
	],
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
	data: [
		"threads.pullRequests",
		"threads.refreshPullRequests",
		"threads.prFiles",
		"threads.prFinish",
		"threads.prCheckLog",
		"threads.prCheckLogFull",
		"threads.prCheckRerun",
		"threads.prReviewReply",
		"threads.prReviewResolve",
		"threads.fixPreview",
		"threads.fixStart",
		"prSubscriptions.list",
		"prSubscriptions.create",
		"prSubscriptions.cancel",
		"prSubscriptions.retry",
		"prSubscriptions.poll",
	],
	words: {
		status: ["failed", "question", "done", "idle", "settled"],
		conditions: ["huge.diff"],
	},
	why: {
		line: "The pull request pane shows a thread's request, its checks and review threads, and starts a thread to fix what fails.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/PrView.test.tsx",
		"src/components/thread/panel/PullRequests.test.tsx",
		"src/components/thread/panel/PrFiles.test.tsx",
		"src/components/thread/panel/PrFinish.test.tsx",
		"src/components/thread/panel/PrSubscriptions.test.tsx",
		"src/components/thread/panel/ReviewReply.test.tsx",
		"src/components/thread/panel/FixDialogs.test.tsx",
		"src/components/thread/panel/pr-fix.test.ts",
		"e2e/sim/thread-panel-a.spec.ts",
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
	data: [
		"browser.status",
		"browser.stream",
		"browser.open",
		"browser.navigate",
		"browser.input",
		"browser.resize",
		"browser.control",
		"browser.close",
		"src/lib/api/hooks/use-browser-orpc.ts#useBrowserStatus",
		"src/lib/api/hooks/use-browser-orpc.ts#useBrowserStream",
	],
	words: { status: ["working", "idle"] },
	why: {
		line: "A browser beside the thread lets the agent see and drive pages while you watch, take control and hand it back.",
		issue: 1061,
	},
	tests: [
		"src/components/thread/panel/HostBrowserPane.test.tsx",
		"src/components/thread/panel/HostBrowserPane.input.test.tsx",
		"src/components/thread/panel/HostBrowserPane.question.test.tsx",
		"e2e/journeys/agent-browser.spec.ts",
		"e2e/journeys/browser-input.spec.ts",
	],
});

export const diff = define.area({
	id: "thread/diff",
	label: "The diff panes and the git state",
	roots: [
		"apps/web/src/components/thread/diff",
		"apps/web/src/components/thread/git",
	],
	data: [
		"threadRuns.getChanges",
		"threadRuns.getChangesPatch",
		"threadRuns.getChangesFile",
		"threadRuns.revertChanges",
		"threads.gitAction",
		"threads.context",
	],
	words: {
		marks: ["gitState"],
		conditions: [
			"huge.diff",
			"git.conflict",
			"git.force-push",
			"git.branch-deleted",
		],
	},
	why: {
		line: "What an agent changed is reviewed in the thread's diff panes, and its git state names the next step.",
		issue: 973,
	},
	tests: [
		"e2e/journeys/diff-panes.spec.ts",
		"e2e/journeys/diff-themes.spec.ts",
		"src/components/thread/diff/DiffSurface.test.tsx",
		"src/components/thread/diff/FileView.test.tsx",
		"src/components/thread/diff/TurnUndo.test.tsx",
		"src/components/thread/diff/LazyTurnUndo.test.tsx",
		"src/components/thread/diff/scope.test.ts",
		"src/components/thread/diff/diff-themes.test.ts",
	],
});

export const terminal = define.area({
	id: "thread/terminal",
	label: "The terminal panel",
	roots: [
		"apps/web/src/components/terminal",
		"apps/runtime/src/transport/terminal",
	],
	data: [
		"terminal.availability",
		"terminal.ticket",
		"src/lib/terminal/use-terminal-availability.ts#useTerminalAvailability",
	],
	words: {},
	why: {
		line: "A terminal on the host sits in the bottom panel, and a command in the app can be copied or staged there for you to run.",
		issue: 931,
	},
	tests: [
		"src/components/terminal/TerminalDock.test.tsx",
		"src/components/terminal/TerminalView.test.tsx",
		"src/components/terminal/Terminal.render.test.tsx",
		"e2e/journeys/terminal-panel.spec.ts",
	],
});
