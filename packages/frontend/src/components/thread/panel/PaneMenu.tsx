// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LucideIcon } from "lucide-react";
import { FolderGit2 } from "lucide-react";
import type { ReactNode } from "react";
import { SurfaceMore } from "@/components/kit/Surface";
import type { AppCtx } from "@/components/shell/app.actions";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import type { TerminalRefusal } from "@/lib/terminal/why";
import { PANE_VIEW, type PanelId } from "./panel-model";

/** A tool the panel can open, and why it cannot here (#1101 category 21). */
export interface PaneTool {
	id: PanelId | "terminal";
	label: string;
	icon: LucideIcon;
	/** What it shows, in a few words. */
	detail: string;
	keys: string[];
	/** Set when the tool cannot open here: why, then what to do. */
	unavailable?: {
		why: string;
		next: string;
		action?: ReactNode;
		/** The terminal's own reason, which its menu row shows. */
		reason?: TerminalRefusal;
	};
}

/** The kind pane is named by the thread's kind; each kind keeps its own icon. */
const KIND_ICON: Record<string, LucideIcon> = {
	project: FolderGit2,
};
export const iconOf = (t: PaneTool) =>
	(t.id === "kind" && KIND_ICON[t.label.toLowerCase()]) || t.icon;

/**
 * The panes a thread can open (#1101 category 21), from the registry (#1127): one row
 * per tool that works here, by its app key. A tool that cannot work here is absent, except
 * the terminal, whose row says why; the New tab page says it for each. Tiling is on a tab's menu and the New tab page.
 */
export function PaneMenu({
	tools,
	trigger,
	side = "bottom",
	open,
}: {
	tools: PaneTool[];
	trigger: ReactNode;
	side?: "top" | "bottom";
	/** Held open, for the gallery. */
	open?: boolean;
}) {
	const works = (id: PaneTool["id"]) =>
		tools.some((t) => t.id === id && !t.unavailable);
	const { bottomPanel } = useLayoutPrefs();
	const terminal = tools.find((t) => t.id === "terminal");
	const refusal = terminal?.unavailable?.reason;
	const ctx: AppCtx = {
		facts: {
			is: {
				paneDetails: works("thread"),
				paneChanges: works("changes"),
				paneFiles: works("files"),
				paneBrowser: works("browser"),
				terminal: !!terminal,
				[`terminal:${bottomPanel ? "open" : "closed"}`]: true,
				...(refusal && { [`terminal:${refusal}`]: true }),
				paneKind: works("kind"),
				paneAll: true,
			},
		},
	};
	return (
		<SurfaceMore
			id="pane.open"
			ctx={ctx}
			trigger={trigger}
			side={side}
			open={open}
		/>
	);
}

export const tileableTool = (t: PaneTool) =>
	t.id !== "terminal" && !t.unavailable && PANE_VIEW[t.id].tile;
