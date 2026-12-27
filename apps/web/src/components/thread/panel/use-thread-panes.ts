// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ActionId } from "@/components/kit/actions";
import { useAppCommand } from "@/lib/app-commands";
import { useHost } from "@/lib/host/session";
import { terminalStore } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import { TERMINAL_WHY } from "@/lib/terminal/why";
import {
	type PaneLayout,
	type PanelId,
	type PanelTab,
	rememberedLayout,
	rememberLayout,
} from "./panel-model";
import { PANEL_TABS, type PanelTabNeed } from "./panel-tabs";

/** A type `+` offers, and why it cannot open here. */
export interface PaneTool {
	id: PanelId | "terminal";
	label: string;
	icon: LucideIcon;
	action: ActionId;
	/** Set when it cannot open here: why, what to do, and the why in three words for a menu row. */
	unavailable?: { why: string; next: string; short: string };
}

const NO_CODE = {
	why: "This thread has no code worktree.",
	next: "Start a thread from a project to get one.",
	short: "No code here",
};

/**
 * A thread's panes (#1101 category 21): what `+` offers, why some of it cannot open here,
 * the keys that open it, and the layout that comes back with the thread.
 */
export function useThreadPanes(o: {
	threadId: string;
	tabs: PanelTab[];
	/** A git worktree: Changes has a diff to draw. */
	workspace: boolean;
	/** Any folder on disk: Files has something to list. */
	folder?: boolean;
	/** Kept for callers; the host browser opens in every app (#1061). */
	desktopBrowser?: boolean;
	onOpen: (id: PanelId) => void;
}) {
	const { threadId, tabs, workspace, onOpen } = o;
	const folder = o.folder ?? workspace;
	const terminal = useTerminalAvailability();
	const host = useHost();
	const [layout, setLayoutState] = useState<PaneLayout>(() =>
		rememberedLayout(host, threadId),
	);
	useEffect(
		() => setLayoutState(rememberedLayout(host, threadId)),
		[host, threadId],
	);
	const setLayout = useCallback(
		(next: (l: PaneLayout) => PaneLayout) =>
			setLayoutState((l) => {
				const out = next(l);
				rememberLayout(host, threadId, out);
				return out;
			}),
		[host, threadId],
	);
	const kind = tabs.some((t) => t.id === "kind");
	const tools = useMemo<PaneTool[]>(() => {
		const unavailable = (needs?: PanelTabNeed): PaneTool["unavailable"] => {
			if (needs === "worktree" && !workspace) return NO_CODE;
			if (needs === "folder" && !folder) return NO_CODE;
			if (needs === "terminal" && terminal && !terminal.available)
				return TERMINAL_WHY[terminal.reason];
		};
		return PANEL_TABS.flatMap(({ pane, label, icon, offer }) => {
			if (!offer) return [];
			const why = unavailable(offer.needs);
			return {
				id: pane,
				label,
				icon,
				action: offer.action,
				...(why ? { unavailable: why } : {}),
			};
		});
	}, [workspace, folder, terminal]);
	const open = useCallback(
		(id: PaneTool["id"]) => {
			if (id === "terminal") {
				terminalStore.requestOpen();
				return;
			}
			setLayout((l) =>
				l.opened.includes(id) ? l : { ...l, opened: [...l.opened, id] },
			);
			onOpen(id);
		},
		[onOpen, setLayout],
	);
	const can = (id: PaneTool["id"]) =>
		tools.some((t) => t.id === id && !t.unavailable);
	useAppCommand("paneChanges", () => open("changes"), can("changes"));
	useAppCommand("paneFiles", () => open("files"), can("files"));
	useAppCommand("paneBrowser", () => open("browser"));
	useAppCommand("panePulls", () => open("pull-requests"));
	useAppCommand("paneSubagents", () => open("sub-agents"));
	useAppCommand("paneKind", () => open("kind"), kind);
	return { tools, layout, setLayout, open };
}
