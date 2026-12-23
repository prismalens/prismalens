// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PanelTabSpec } from "@/registry/kinds/panelTab";
import type { PanelTabId } from "@/registry/registry.gen";
import {
	browserTab,
	changesTab,
	detailsTab,
	filesTab,
	fileTab,
	kindTab,
	pullRequestsTab,
	pullRequestTab,
	subagentsTab,
	subagentTab,
	terminalTab,
} from "./panel.panelTabs";

export type { PanelTabNeed } from "@/registry/kinds/panelTab";
export type { PanelTabId };

export type PanelTabEntry = PanelTabSpec & { id: PanelTabId };

/** Every registered tab type, in the order the New tab page lists the ones it offers. */
const TABS: { readonly [Id in PanelTabId]: PanelTabSpec } = {
	details: detailsTab,
	changes: changesTab,
	files: filesTab,
	file: fileTab,
	browser: browserTab,
	terminal: terminalTab,
	"pull-requests": pullRequestsTab,
	"pull-request": pullRequestTab,
	"sub-agents": subagentsTab,
	"sub-agent": subagentTab,
	kind: kindTab,
};

export const PANEL_TABS: readonly PanelTabEntry[] = (
	Object.keys(TABS) as PanelTabId[]
).map((id) => ({ ...TABS[id], id }));

export const panelTabOf = (id: PanelTabId): Omit<PanelTabSpec, "id"> =>
	TABS[id];

export const findPanelTab = (id: unknown): PanelTabEntry | undefined =>
	PANEL_TABS.find((t) => t.id === id);
