// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const settings = define.area({
	id: "settings",
	label: "Settings: integrations, appearance, devices and the danger zone",
	roots: [
		"packages/frontend/src/routes/_authenticated/settings",
		"packages/frontend/src/components/settings",
		"packages/frontend/src/components/apps",
		"packages/frontend/src/routes/connect.$address.requests.$id.tsx",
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
