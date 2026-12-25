// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AppWindow,
	Bot,
	FileCode2,
	FileText,
	FolderTree,
	GitPullRequest,
	Globe,
	Layers,
	SquareChevronRight,
	SquareTerminal,
} from "lucide-react";
import { define } from "@/registry/define";

export const changesTab = define.panelTab({
	id: "changes",
	label: "Changes",
	icon: FileCode2,
	pane: "changes",
	offer: { action: "app.paneChanges", needs: "worktree" },
	states: { default: "pane-tabs", phone: "pane-tabs" },
	stored: [{ column: "panel", value: "changes" }],
});

export const filesTab = define.panelTab({
	id: "files",
	label: "Files",
	icon: FolderTree,
	pane: "files",
	offer: { action: "app.paneFiles", needs: "folder" },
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
	offer: { action: "app.paneBrowser" },
	states: { default: "browser", phone: "browser" },
	stored: [{ column: "panel", value: "browser" }],
});

export const terminalTab = define.panelTab({
	id: "terminal",
	label: "Terminal",
	icon: SquareTerminal,
	pane: "terminal",
	offer: { action: "app.terminal", needs: "terminal" },
	states: { default: "pane-new-tab", phone: "pane-new-tab" },
	stored: [{ column: "panel", value: "terminal" }],
});

export const pullRequestsTab = define.panelTab({
	id: "pull-requests",
	label: "Pull requests",
	icon: GitPullRequest,
	pane: "thread",
	place: { section: "pull-requests" },
	offer: { action: "app.panePulls" },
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
	offer: { action: "app.paneSubagents" },
	states: { default: "details-subagent-list", phone: "details-subagent-list" },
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

export const pageTab = define.panelTab({
	id: "page",
	label: "Page",
	icon: AppWindow,
	pane: "page",
	// The publishing event's `branch:seq`
	placeOf: (page) => ({ page }),
	temporary: true,
	states: { default: "artifact-failures", phone: "artifact-failures" },
	stored: [{ column: "panel", value: "page" }],
});

export const commandTab = define.panelTab({
	id: "command",
	label: "Command",
	icon: SquareChevronRight,
	pane: "command",
	// The ask that wants to run it
	placeOf: (command) => ({ command }),
	temporary: true,
	states: { default: "ask-command-whole", phone: "ask-command-whole" },
	stored: [{ column: "panel", value: "command" }],
});

/** The thread's project and its scripts. The palette opens it; `+` does not list it. */
export const kindTab = define.panelTab({
	id: "kind",
	label: "Project",
	icon: Layers,
	pane: "kind",
	states: { default: "kind-scripts", phone: "kind-scripts" },
	stored: [{ column: "panel", value: "kind" }],
});
