// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const settings = define.area({
	id: "settings",
	label: "Settings: integrations, appearance, devices and the danger zone",
	roots: [
		"apps/web/src/routes/_authenticated/settings",
		"apps/web/src/components/settings",
		"apps/web/src/components/usage",
		"apps/runtime/src/agents/usage",
		"apps/runtime/src/integrations/api",
	],
	data: [
		"settings.telemetry.get",
		"settings.agentSetup.sharedSet",
		"pairing.manage.listDevices",
		"runWorkspaces.get",
		"sources.gitHosts",
		"usage.limits",
		"usage.summary",
		"browser.getSettings",
		"previews.list",
	],
	words: { marks: ["loadedState", "loadedVia", "modelCapability", "usage"] },
	why: {
		line: "A person sets up the host here: each page saves as it changes, and only the open page's code loads.",
		issue: 1101,
	},
	tests: [
		"src/components/settings/SettingsFrame.test.tsx",
		"src/components/settings/settings-pages.test.tsx",
		"src/components/settings/DevicesTab.test.tsx",
		"src/components/settings/DangerZoneSettings.test.tsx",
		"src/components/usage/UsageView.test.tsx",
		"e2e/features/devices.feature",
		"e2e/features/settings.feature",
		"e2e/journeys/integrations-settings.spec.ts",
		"e2e/journeys/settings-frame.spec.ts",
	],
});

export const agents = define.area({
	id: "settings/agents",
	label: "Agents: adding, checking and choosing the agents a thread runs",
	roots: [
		"apps/web/src/components/agent",
		"apps/web/src/components/settings/agent.surface.ts",
	],
	data: ["settings.harnesses.getHarnesses", "settings.harnesses.getSettings"],
	words: { marks: ["agentReady", "modelCapability", "permission"] },
	why: {
		line: "Agents that can run are offered first; the rest stay quiet until Add agent sets one up.",
		issue: 907,
	},
	tests: [
		"src/components/agent/AgentControl.test.tsx",
		"src/components/agent/AgentPicker.catalogue.test.tsx",
		"src/components/agent/agent-readiness.test.ts",
		"src/components/settings/AddAgentDialog.test.tsx",
		"e2e/journeys/add-agent.spec.ts",
		"e2e/journeys/agent-updates.spec.ts",
		"e2e/journeys/settings-harness.spec.ts",
	],
});

export const about = define.area({
	id: "settings/about",
	label: "About: the version, the release channel and updates",
	roots: ["apps/web/src/components/settings/about"],
	data: [
		"settings.about.get",
		"settings.update.status",
		"settings.update.prefs",
	],
	words: {},
	why: {
		line: "The version, its channel and how it updates are read and changed in one place, on the host that runs it.",
		issue: 1024,
	},
	tests: [
		"src/components/settings/AboutSettings.test.tsx",
		"src/components/settings/about/UpdatesPanel.test.tsx",
		"src/components/settings/about/update-words.test.ts",
		"e2e/journeys/release-channel.spec.ts",
	],
});

export const apps = define.area({
	id: "settings/apps",
	label: "Connected apps: the apps that use PrismaLens, and their sign-in page",
	roots: [
		"apps/web/src/components/apps",
		"apps/web/src/routes/connect.$address.requests.$id.tsx",
	],
	data: [
		"toolClients.manage.list",
		"toolClients.manage.activity",
		"toolClients.manage.setup",
		"toolClients.signIn",
	],
	words: {},
	why: {
		line: "Someone who drives PrismaLens from another app decides here which app may, what it can do and in which projects.",
		issue: 1241,
	},
	tests: [
		"src/components/apps/ConnectedApps.test.tsx",
		"src/components/apps/AppDetail.test.tsx",
		"src/components/apps/ConnectAgain.test.tsx",
		"src/components/apps/SignInPage.test.tsx",
		"src/components/apps/app-text.test.ts",
	],
});
