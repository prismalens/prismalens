// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/wire/config/harness";
import type { ComponentType } from "react";
import { Loading, Problem } from "@/components/shared/State";
import { lazyPart } from "@/lib/lazy";
import type { SettingsTab } from "./settings-sections";

export interface SettingsPageProps {
	agent?: HarnessId;
	add?: boolean;
	/** The Tools page's open server. */
	server?: string;
	/** How a sign-in to a tool server came back. */
	signIn?: "done" | "failed";
	/** Connected apps' open app. */
	app?: string;
}

const page = (
	load: () => Promise<ComponentType<SettingsPageProps>>,
): ComponentType<SettingsPageProps> & {
	preload: (now?: boolean) => Promise<unknown>;
} =>
	lazyPart(load, <Loading rows={3} />, {
		now: true,
		failed: (retry) => (
			<Problem text="This page didn't load." onRetry={retry} />
		),
	});

/**
 * Each settings page's code, loaded when it opens: a cold Settings load fetches one page,
 * not all fifteen with the charts (#1130). The route's loader starts the open one's code.
 */
export const SETTINGS_PAGES: Record<SettingsTab, ReturnType<typeof page>> = {
	general: page(() =>
		import("./GeneralSettings").then((m) => () => <m.GeneralSettings />),
	),
	projects: page(() =>
		import("@/components/projects/ProjectList").then(
			(m) =>
				({ add }: SettingsPageProps) => <m.ProjectList add={add} />,
		),
	),
	triggers: page(() =>
		import("./TriggersSettings").then((m) => () => <m.TriggersSettings />),
	),
	models: page(() =>
		import("./ModelsSettings").then((m) => () => <m.ModelsSettings />),
	),
	permissions: page(() =>
		import("./PermissionsSettings").then((m) => () => (
			<m.PermissionsSettings />
		)),
	),
	organizer: page(() =>
		import("./AgentThreadsSettings").then((m) => () => <m.OrganizerSettings />),
	),
	shortcuts: page(() =>
		import("./ShortcutsSettings").then((m) => () => <m.ShortcutsSettings />),
	),
	browser: page(() =>
		import("./BrowserSettings").then((m) => () => <m.BrowserSettings />),
	),
	appearance: page(() =>
		import("./AppearanceSettings").then((m) => () => <m.AppearanceSettings />),
	),
	agent: page(() =>
		Promise.all([import("./AgentDetail"), import("./HarnessSettings")]).then(
			([d, h]) =>
				({ agent, add }: SettingsPageProps) =>
					agent ? (
						<d.AgentDetail id={agent} />
					) : (
						<h.HarnessSettings add={add} />
					),
		),
	),
	tools: page(() =>
		import("./ToolsSettings").then(
			(m) =>
				({ server, signIn }: SettingsPageProps) => (
					<m.ToolsSettings server={server} signIn={signIn} />
				),
		),
	),
	apps: page(() =>
		import("@/components/apps/ConnectedApps").then(
			(m) =>
				({ app }: SettingsPageProps) => <m.ConnectedApps app={app} />,
		),
	),
	runs: page(() =>
		import("./RunWorkspaceSettings").then((m) => () => (
			<m.RunWorkspaceSettings />
		)),
	),
	pullRequests: page(() =>
		import("./SourceDisplaySettings").then((m) => m.PullRequestSettings),
	),
	gitHosts: page(() =>
		import("./GitHostsSettings").then((m) => m.GitHostsSettings),
	),
	notifications: page(() =>
		import("./NotificationsSettings").then((m) => () => (
			<m.NotificationsSettings />
		)),
	),
	devices: page(() =>
		import("./DevicesTab").then((m) => () => <m.DevicesTab />),
	),
	usage: page(() =>
		import("@/components/usage/UsageView").then((m) => () => <m.UsageView />),
	),
	telemetry: page(() =>
		import("./TelemetrySettings").then((m) => () => <m.TelemetrySettings />),
	),
	previews: page(() =>
		import("./PreviewsSettings").then((m) => () => <m.PreviewsSettings />),
	),
	about: page(() =>
		import("./AboutSettings").then((m) => () => <m.AboutSettings />),
	),
};

// A cold load starts the open page's code with the route's, not after its first render (#1130).
if (typeof window !== "undefined" && location.pathname === "/settings") {
	const tab = new URLSearchParams(location.search)
		.get("tab")
		?.replace(/"/g, "");
	void SETTINGS_PAGES[(tab ?? "general") as SettingsTab]
		?.preload(true)
		.catch(() => {});
}
