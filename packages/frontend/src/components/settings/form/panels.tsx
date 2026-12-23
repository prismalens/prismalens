// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ComponentType } from "react";
import { Loading, Problem } from "@/components/shared/State";
import { lazyPart } from "@/lib/lazy";

export interface PanelProps {
	/** Opens the panel's Add form at once. */
	add?: boolean;
}

export interface Panel {
	Draw: ComponentType<PanelProps> & {
		preload: (now?: boolean) => Promise<unknown>;
	};
	/** It draws its own headings, so the group's is left out. */
	titled?: true;
}

const panel = (load: () => Promise<ComponentType<PanelProps>>): Panel["Draw"] =>
	lazyPart(load, <Loading rows={3} />, {
		now: true,
		failed: (retry) => <Problem text="This didn't load." onRetry={retry} />,
	});

/**
 * What draws an entry with no single value (`nav`), by its id: a list, a log, a set of actions.
 * Each loads with the page that shows it, so a cold Settings load fetches one page (#1130).
 */
export const PANELS: Readonly<Record<string, Panel>> = {
	"notifications.limits": {
		Draw: panel(() => import("../NotifyHere").then((m) => m.NotifyHere)),
	},
	"devices.devices": {
		Draw: panel(() => import("../DevicesTab").then((m) => m.DevicesTab)),
		titled: true,
	},
	"agent.agents": {
		Draw: panel(() => import("../HarnessSettings").then((m) => m.AgentList)),
		titled: true,
	},
	"agent.sharedSet": {
		Draw: panel(() =>
			import("../SharedSetSettings").then((m) => m.SharedSetSettings),
		),
		titled: true,
	},
	"projects.list": {
		Draw: panel(() =>
			import("@/components/projects/ProjectList").then((m) => m.ProjectList),
		),
		titled: true,
	},
	"runs.disk": {
		Draw: panel(() =>
			import("../RunWorkspaceSettings").then((m) => m.DiskGroup),
		),
		titled: true,
	},
	"runs.removals": {
		Draw: panel(() =>
			import("../RunWorkspaceSettings").then((m) => m.RecentRemovals),
		),
		titled: true,
	},
	"gitHosts.signIn": {
		Draw: panel(() =>
			import("../GitHostsSettings").then((m) => m.GitHostsSettings),
		),
	},
	"triggers.list": {
		Draw: panel(() =>
			import("../TriggersSettings").then((m) => m.TriggersSettings),
		),
		titled: true,
	},
	"browser.clear": {
		Draw: panel(() => import("../BrowserSettings").then((m) => m.ClearBrowser)),
	},
	"usage.usage": {
		Draw: panel(() =>
			import("@/components/usage/UsageView").then((m) => m.UsageView),
		),
		titled: true,
	},
	"telemetry.sent": {
		Draw: panel(() =>
			import("../TelemetrySettings").then((m) => m.TelemetrySent),
		),
		titled: true,
	},
	"about.updates": {
		Draw: panel(() => import("../AboutSettings").then((m) => m.AboutSettings)),
		titled: true,
	},
	"shortcuts.list": {
		Draw: panel(() =>
			import("../ShortcutsSettings").then((m) => m.ShortcutsSettings),
		),
		titled: true,
	},
};
