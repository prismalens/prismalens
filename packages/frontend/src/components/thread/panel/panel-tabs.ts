// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PanelTabSpec } from "@/registry/kinds/panelTab";
import type { PanelTabId } from "@/registry/registry.gen";
import {
	browserTab,
	changesTab,
	commandTab,
	filesTab,
	fileTab,
	kindTab,
	pageTab,
	pullRequestsTab,
	pullRequestTab,
	subagentsTab,
	subagentTab,
	terminalTab,
} from "./panel.panelTabs";

export type { PanelTabNeed } from "@/registry/kinds/panelTab";
export type { PanelTabId };

export type PanelTabEntry = PanelTabSpec & { id: PanelTabId };

/** Every registered tab type, in the order `+` lists the ones it offers. */
const TABS: { readonly [Id in PanelTabId]: PanelTabSpec } = {
	browser: browserTab,
	terminal: terminalTab,
	changes: changesTab,
	files: filesTab,
	"pull-requests": pullRequestsTab,
	"sub-agents": subagentsTab,
	kind: kindTab,
	file: fileTab,
	"pull-request": pullRequestTab,
	"sub-agent": subagentTab,
	page: pageTab,
	command: commandTab,
};

export const PANEL_TABS: readonly PanelTabEntry[] = (
	Object.keys(TABS) as PanelTabId[]
).map((id) => ({ ...TABS[id], id }));

export const panelTabOf = (id: PanelTabId): Omit<PanelTabSpec, "id"> =>
	TABS[id];

export const findPanelTab = (id: unknown): PanelTabEntry | undefined =>
	PANEL_TABS.find((t) => t.id === id);
