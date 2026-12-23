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
	type LucideIcon,
	PanelRight,
	SquareTerminal,
} from "lucide-react";
import type { ActionId } from "@/registry/registry.gen";
import type { PanelId, PanelSearch } from "./panel-model";

/** What the right panel can hold: a thing outside the conversation, or an agent at work. */
export type PanelTabId =
	| "details"
	| "changes"
	| "files"
	| "file"
	| "browser"
	| "terminal"
	| "pull-requests"
	| "pull-request"
	| "sub-agents"
	| "sub-agent"
	| "kind";

/** What a thread must have before a tab can open in it. */
export type PanelTabNeed = "worktree" | "folder" | "terminal" | "subject";

export interface PanelTabType {
	label: string;
	icon: LucideIcon;
	/** The pane that draws it; `terminal` is the bottom panel. */
	pane: PanelId | "terminal";
	/** Where in that pane it is. */
	place?: PanelSearch;
	/** Set when there can be many: opening one names which, and this is where that one is. */
	placeOf?: (key: string) => PanelSearch;
	/** Set when the New tab page lists it: the action whose key opens it, and what it shows. */
	offer?: { action: ActionId; detail: string; needs?: PanelTabNeed };
}

/** Every tab type, in the order the New tab page lists the ones it offers. */
const TABS: { readonly [Id in PanelTabId]: PanelTabType } = {
	details: {
		label: "Details",
		icon: PanelRight,
		pane: "thread",
		offer: {
			action: "app.paneDetails",
			detail: "Pull requests, child threads, steps",
		},
	},
	changes: {
		label: "Changes",
		icon: FileCode2,
		pane: "changes",
		offer: {
			action: "app.paneChanges",
			detail: "The diff, by turn or against base",
			needs: "worktree",
		},
	},
	files: {
		label: "Files",
		icon: FolderTree,
		pane: "files",
		offer: {
			action: "app.paneFiles",
			detail: "The worktree's files",
			needs: "folder",
		},
	},
	file: {
		label: "File",
		icon: FileText,
		pane: "files",
		// `<repo>:<path>`
		placeOf: (path) => ({ path }),
	},
	browser: {
		label: "Browser",
		icon: Globe,
		pane: "browser",
		offer: {
			action: "app.paneBrowser",
			detail: "A browser you and the agent share",
		},
	},
	terminal: {
		label: "Terminal",
		icon: SquareTerminal,
		pane: "terminal",
		offer: {
			action: "app.terminal",
			detail: "A shell on the host, below the thread",
			needs: "terminal",
		},
	},
	"pull-requests": {
		label: "Pull requests",
		icon: GitPullRequest,
		pane: "thread",
		place: { section: "pull-requests" },
	},
	"pull-request": {
		label: "Pull request",
		icon: GitPullRequest,
		pane: "thread",
		placeOf: (id) => ({ section: `pull-requests:${id}` }),
	},
	"sub-agents": {
		label: "Sub-agents",
		icon: Bot,
		pane: "thread",
		// Details lists sub-agents under what the thread started.
		place: { section: "threads" },
	},
	"sub-agent": {
		label: "Sub-agent",
		icon: Bot,
		pane: "thread",
		placeOf: (sessionId) => ({ section: `sub-agent:${sessionId}` }),
	},
	kind: {
		label: "Project or schedule",
		icon: Layers,
		pane: "kind",
		offer: {
			action: "app.paneKind",
			detail: "What this thread is about",
			needs: "subject",
		},
	},
};

export type PanelTabEntry = PanelTabType & { id: PanelTabId };

export const PANEL_TABS: readonly PanelTabEntry[] = (
	Object.keys(TABS) as PanelTabId[]
).map((id) => ({ id, ...TABS[id] }));

export const panelTabOf = (id: PanelTabId): PanelTabType => TABS[id];

export const findPanelTab = (id: unknown): PanelTabEntry | undefined =>
	PANEL_TABS.find((t) => t.id === id);
