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
import { PANEL_PLACES } from "./panel-places";

export const detailsTab = define.panelTab({
	id: "details",
	label: "Details",
	icon: PanelRight,
	...PANEL_PLACES.details,
	offer: {
		action: "app.paneDetails",
		detail: "PRs, child threads, steps",
	},
	states: { default: "details-full", phone: "details-full" },
	stored: [{ column: "panel", value: "details" }],
});

export const changesTab = define.panelTab({
	id: "changes",
	label: "Changes",
	icon: FileCode2,
	...PANEL_PLACES.changes,
	offer: {
		action: "app.paneChanges",
		detail: "By turn or against base",
		needs: "worktree",
	},
	states: { default: "pane-tabs", phone: "pane-tabs" },
	stored: [{ column: "panel", value: "changes" }],
});

export const filesTab = define.panelTab({
	id: "files",
	label: "Files",
	icon: FolderTree,
	...PANEL_PLACES.files,
	offer: {
		action: "app.paneFiles",
		detail: "In the worktree",
		needs: "folder",
	},
	states: { default: "pane-tabs", phone: "pane-tabs" },
	stored: [{ column: "panel", value: "files" }],
});

export const fileTab = define.panelTab({
	id: "file",
	label: "File",
	icon: FileText,
	...PANEL_PLACES.file,
	temporary: true,
	states: { default: "message-files-code", phone: "message-files-code" },
	stored: [{ column: "panel", value: "file" }],
});

export const browserTab = define.panelTab({
	id: "browser",
	label: "Browser",
	icon: Globe,
	...PANEL_PLACES.browser,
	offer: {
		action: "app.paneBrowser",
		detail: "Shared with the agent",
	},
	states: { default: "browser", phone: "browser" },
	stored: [{ column: "panel", value: "browser" }],
});

export const terminalTab = define.panelTab({
	id: "terminal",
	label: "Terminal",
	icon: SquareTerminal,
	...PANEL_PLACES.terminal,
	offer: {
		action: "app.terminal",
		detail: "A shell on the host",
		needs: "terminal",
	},
	states: { default: "pane-new-tab", phone: "pane-new-tab" },
	stored: [{ column: "panel", value: "terminal" }],
});

export const pullRequestsTab = define.panelTab({
	id: "pull-requests",
	label: "Pull requests",
	icon: GitPullRequest,
	...PANEL_PLACES["pull-requests"],
	states: { default: "pr-tones", phone: "pr-tones" },
	stored: [{ column: "panel", value: "pull-requests" }],
});

export const pullRequestTab = define.panelTab({
	id: "pull-request",
	label: "Pull request",
	icon: GitPullRequest,
	...PANEL_PLACES["pull-request"],
	temporary: true,
	states: { default: "pr-checks-fix", phone: "pr-checks-fix" },
	stored: [{ column: "panel", value: "pull-request" }],
});

export const subagentsTab = define.panelTab({
	id: "sub-agents",
	label: "Sub-agents",
	icon: Bot,
	...PANEL_PLACES["sub-agents"],
	states: { default: "details-started", phone: "details-started" },
	stored: [{ column: "panel", value: "sub-agents" }],
});

export const subagentTab = define.panelTab({
	id: "sub-agent",
	label: "Sub-agent",
	icon: Bot,
	...PANEL_PLACES["sub-agent"],
	temporary: true,
	states: { default: "subagent-pane-running", phone: "subagent-pane-running" },
	stored: [{ column: "panel", value: "sub-agent" }],
});

export const kindTab = define.panelTab({
	id: "kind",
	label: "Project or schedule",
	icon: Layers,
	...PANEL_PLACES.kind,
	offer: {
		action: "app.paneKind",
		detail: "What this thread is about",
		needs: "subject",
	},
	states: { default: "kind-scripts", phone: "kind-scripts" },
	stored: [{ column: "panel", value: "kind" }],
});
