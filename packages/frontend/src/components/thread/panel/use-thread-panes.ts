// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LucideIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import type { ActionId } from "@/components/kit/actions";
import { useAppCommand } from "@/lib/app-commands";
import { bindingOf } from "@/lib/shortcuts";
import { terminalStore } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import type { OpenAsk } from "./dock-tabs";
import { searchOfTab } from "./open-tab";
import type { PanelSearch } from "./panel-model";
import { PANEL_TABS, type PanelTabId, type PanelTabNeed } from "./panel-tabs";

/** A type `+` offers, and why it cannot open here. */
export interface PaneTool {
	id: PanelTabId;
	label: string;
	icon: LucideIcon;
	action: ActionId;
	/** The binding that opens it. */
	keys: string;
	/** Set when it cannot open here: why, what to do, and the why in three words for a menu row. */
	unavailable?: { why: string; next: string; short: string };
}

const TERMINAL_WHY = {
	"not-host": {
		why: "The terminal opens only on the host.",
		next: "Open PrismaLens on that machine, or use Copy on any command.",
		short: "Only on the host",
	},
	"no-key": {
		why: "This browser has no terminal key.",
		next: "Run pl pair --operator on the host and open its link here.",
		short: "No terminal key",
	},
	unsupported: {
		why: "The terminal module did not load here.",
		next: "Use Copy on any command instead.",
		short: "Did not load",
	},
} as const;

const NO_CODE = {
	why: "This thread has no code worktree.",
	next: "Start a thread from a project to get one.",
	short: "No code here",
};

/** What `+` offers in this thread, why some of it cannot open here, and the keys that open it. */
export function useThreadPanes(o: {
	/** The thread's kind in a word, such as Project; null when it is about nothing. */
	subject: string | null;
	/** A git worktree: Changes has a diff to draw. */
	workspace: boolean;
	/** Any folder on disk: Files has something to list. */
	folder: boolean;
	show: (search: PanelSearch, how: { from: OpenAsk["from"] }) => void;
}): {
	tools: PaneTool[];
	open: (id: PanelTabId, from?: OpenAsk["from"]) => void;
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
		return PANEL_TABS.flatMap(({ id, label, icon, offer }) => {
			if (!offer) return [];
			const why = unavailable(offer.needs);
			return {
				id,
				label,
				icon,
				action: offer.action,
				keys: bindingOf(offer.action),
				...(why ? { unavailable: why } : {}),
			};
		});
	}, [workspace, folder, terminal]);
	const open = useCallback(
		(id: PanelTabId, from: OpenAsk["from"] = "plus") => {
			if (id === "terminal") {
				terminalStore.requestOpen();
				return;
			}
			const search = searchOfTab({ type: id });
			if (search) show(search, { from });
		},
		[show],
	);
	const can = (id: PanelTabId) =>
		tools.some((t) => t.id === id && !t.unavailable);
	useAppCommand("panePulls", () => open("pull-requests", "key"));
	useAppCommand("paneSubagents", () => open("sub-agents", "key"));
	useAppCommand("paneChanges", () => open("changes", "key"), can("changes"));
	useAppCommand("paneFiles", () => open("files", "key"), can("files"));
	useAppCommand("paneBrowser", () => open("browser", "key"));
	useAppCommand("paneKind", () => open("kind", "key"), !!subject);
	return { tools, open };
}
