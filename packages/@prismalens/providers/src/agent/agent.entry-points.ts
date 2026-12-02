// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineEntryPoint } from "../descriptor.ts";

export const settingsAgents = defineEntryPoint({
	id: "settings.agents",
	family: "agent",
	required: true,
	about:
		"Settings → Agents: each agent's readiness, sign-in and permission level.",
	screen: "packages/frontend/src/components/settings/HarnessSettings.tsx",
});

export const agentPicker = defineEntryPoint({
	id: "composer.agent-picker",
	family: "agent",
	required: true,
	about:
		"The agent picker on every composer and schedule, where a run chooses its agent.",
	screen: "packages/frontend/src/components/agent/AgentPicker.tsx",
});

export const homeAgentReady = defineEntryPoint({
	id: "home.agent-ready",
	family: "agent",
	required: true,
	about: "The agent chip on Home: ready, or what to fix.",
	screen: "packages/frontend/src/components/home/HomeComposer.tsx",
});

export const projectsImport = defineEntryPoint({
	id: "projects.import",
	family: "agent",
	required: false,
	about: "The folders the agent's local history names, offered as projects.",
	screen: "packages/frontend/src/components/projects/ImportProjects.tsx",
});
