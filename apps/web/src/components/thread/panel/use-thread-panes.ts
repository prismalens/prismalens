// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useCallback, useMemo } from "react";
import type { ActionId } from "@/components/kit/actions";
import { useAppCommand } from "@/lib/app-commands";
import { terminalStore } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import { TERMINAL_WHY } from "@/lib/terminal/why";
import type { OpenAsk } from "./dock-tabs";
import type { PanelId, PanelSearch } from "./panel-model";
import { PANEL_TABS, type PanelTabNeed } from "./panel-tabs";

/** A type `+` offers, and why it cannot open here. */
export interface PaneTool {
	id: PanelId | "terminal";
	label: string;
	action: ActionId;
	/** Set when it cannot open here: why, what to do, and the why in three words for a menu row. */
	unavailable?: { why: string; next: string; short: string };
}

const NO_CODE = {
	why: "This thread has no code worktree.",
	next: "Start a thread from a project to get one.",
	short: "No code here",
};

/** What `+` offers in this thread, why some of it cannot open here, and the keys that open it. */
export function useThreadPanes(o: {
	/** What the thread is about in a word, such as Project; null when it is about nothing. */
	subject: string | null;
	/** A git worktree: Changes has a diff to draw. */
	workspace: boolean;
	/** Any folder on disk: Files has something to list. */
	folder: boolean;
	show: (search: PanelSearch, how: { from: OpenAsk["from"] }) => void;
}): {
	tools: PaneTool[];
	open: (id: PaneTool["id"], from?: OpenAsk["from"]) => void;
} {
	const { subject, workspace, folder, show } = o;
	const terminal = useTerminalAvailability();
	const tools = useMemo<PaneTool[]>(() => {
		const unavailable = (needs?: PanelTabNeed): PaneTool["unavailable"] => {
			if (needs === "worktree" && !workspace) return NO_CODE;
			if (needs === "folder" && !folder) return NO_CODE;
			if (needs === "terminal" && terminal && !terminal.available)
				return TERMINAL_WHY[terminal.reason];
		};
		return PANEL_TABS.flatMap(({ pane, label, offer }) => {
			if (!offer) return [];
			const why = unavailable(offer.needs);
			return {
				id: pane,
				label,
				action: offer.action,
				...(why ? { unavailable: why } : {}),
			};
		});
	}, [workspace, folder, terminal]);
	const open = useCallback(
		(id: PaneTool["id"], from: OpenAsk["from"] = "plus") => {
			if (id === "terminal") terminalStore.requestOpen();
			else show({ panel: id }, { from });
		},
		[show],
	);
	const can = (id: PaneTool["id"]) =>
		tools.some((t) => t.id === id && !t.unavailable);
	useAppCommand("paneChanges", () => open("changes", "key"), can("changes"));
	useAppCommand("paneFiles", () => open("files", "key"), can("files"));
	useAppCommand("paneBrowser", () => open("browser", "key"));
	useAppCommand("panePulls", () => open("pull-requests", "key"));
	useAppCommand("paneSubagents", () => open("sub-agents", "key"));
	useAppCommand("paneKind", () => open("kind", "key"), !!subject);
	return { tools, open };
}
