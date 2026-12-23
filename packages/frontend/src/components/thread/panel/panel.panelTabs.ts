// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Bot,
	FileCode2,
	FileText,
	FolderTree,
	GitPullRequest,
	Globe,
	Layers,
	PanelRight,
	SquareTerminal,
} from "lucide-react";
import { define } from "@/registry/define";

export const detailsTab = define.panelTab({
	id: "details",
	label: "Details",
	icon: PanelRight,
	pane: "thread",
	offer: {
		action: "app.paneDetails",
		detail: "The plan, steps and session",
	},
	states: { default: "details-full", phone: "details-full" },
	stored: [{ column: "panel", value: "details" }],
});

export const changesTab = define.panelTab({
	id: "changes",
	label: "Changes",
	icon: FileCode2,
	pane: "changes",
	offer: {
		action: "app.paneChanges",
		detail: "The diff, by turn or against base",
		needs: "worktree",
	},
	states: { default: "pane-tabs", phone: "pane-tabs" },
	stored: [{ column: "panel", value: "changes" }],
});

export const filesTab = define.panelTab({
	id: "files",
	label: "Files",
	icon: FolderTree,
	pane: "files",
	offer: {
		action: "app.paneFiles",
		detail: "The worktree's files",
		needs: "folder",
	},
	states: { default: "pane-tabs", phone: "pane-tabs" },
	stored: [{ column: "panel", value: "files" }],
});

export const fileTab = define.panelTab({
	id: "file",
	label: "File",
	icon: FileText,
	pane: "files",
	// `<repo>:<path>`
	placeOf: (path) => ({ path }),
	temporary: true,
	states: { default: "message-files-code", phone: "message-files-code" },
	stored: [{ column: "panel", value: "file" }],
});

export const browserTab = define.panelTab({
	id: "browser",
	label: "Browser",
	icon: Globe,
	pane: "browser",
	offer: {
		action: "app.paneBrowser",
		detail: "A browser you and the agent share",
	},
	states: { default: "browser", phone: "browser" },
	stored: [{ column: "panel", value: "browser" }],
});

export const terminalTab = define.panelTab({
	id: "terminal",
	label: "Terminal",
	icon: SquareTerminal,
	pane: "terminal",
	offer: {
		action: "app.terminal",
		detail: "A shell on the host, below the thread",
		needs: "terminal",
	},
	states: { default: "pane-new-tab", phone: "pane-new-tab" },
	stored: [{ column: "panel", value: "terminal" }],
});

export const pullRequestsTab = define.panelTab({
	id: "pull-requests",
	label: "Pull requests",
	icon: GitPullRequest,
	pane: "thread",
	place: { section: "pull-requests" },
	offer: {
		action: "app.panePulls",
		detail: "This thread's pull requests and their checks",
	},
	states: { default: "pr-tones", phone: "pr-tones" },
	stored: [{ column: "panel", value: "pull-requests" }],
});

export const pullRequestTab = define.panelTab({
	id: "pull-request",
	label: "Pull request",
	icon: GitPullRequest,
	pane: "thread",
	placeOf: (id) => ({ section: `pull-requests:${id}` }),
	temporary: true,
	states: { default: "pr-checks-fix", phone: "pr-checks-fix" },
	stored: [{ column: "panel", value: "pull-request" }],
});

export const subagentsTab = define.panelTab({
	id: "sub-agents",
	label: "Sub-agents",
	icon: Bot,
	pane: "thread",
	place: { section: "sub-agents" },
	offer: {
		action: "app.paneSubagents",
		detail: "Agents this thread started",
	},
	states: { default: "details-started", phone: "details-started" },
	stored: [{ column: "panel", value: "sub-agents" }],
});

export const subagentTab = define.panelTab({
	id: "sub-agent",
	label: "Sub-agent",
	icon: Bot,
	pane: "thread",
	placeOf: (sessionId) => ({ section: `sub-agent:${sessionId}` }),
	temporary: true,
	states: { default: "subagent-pane-running", phone: "subagent-pane-running" },
	stored: [{ column: "panel", value: "sub-agent" }],
});

export const kindTab = define.panelTab({
	id: "kind",
	label: "Project or schedule",
	icon: Layers,
	pane: "kind",
	offer: {
		action: "app.paneKind",
		detail: "What this thread is about",
		needs: "subject",
	},
	states: { default: "kind-scripts", phone: "kind-scripts" },
	stored: [{ column: "panel", value: "kind" }],
});
