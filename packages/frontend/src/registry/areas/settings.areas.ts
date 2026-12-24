// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const settings = define.area({
	id: "settings",
	label: "Settings: integrations, appearance, devices and the danger zone",
	roots: [
		"packages/frontend/src/routes/_authenticated/settings",
		"packages/frontend/src/components/settings",
		"packages/frontend/src/components/usage",
		"packages/api/src/modules/usage",
		"packages/api/src/modules/integrations",
	],
});

export const agents = define.area({
	id: "settings/agents",
	label: "Agents: adding, checking and choosing the agents a thread runs",
	roots: [
		"packages/frontend/src/components/agent",
		"packages/frontend/src/components/settings/agent.surface.ts",
	],
});

export const about = define.area({
	id: "settings/about",
	label: "About: the version, the release channel and updates",
	roots: ["packages/frontend/src/components/settings/about"],
});

export const apps = define.area({
	id: "settings/apps",
	label: "Connected apps: the apps that use PrismaLens, and their sign-in page",
	roots: [
		"packages/frontend/src/components/apps",
		"packages/frontend/src/routes/connect.$address.requests.$id.tsx",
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
