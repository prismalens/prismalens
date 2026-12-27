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
		"apps/runtime/src/modules/usage",
		"apps/runtime/src/modules/integrations",
	],
});

export const agents = define.area({
	id: "settings/agents",
	label: "Agents: adding, checking and choosing the agents a thread runs",
	roots: [
		"apps/web/src/components/agent",
		"apps/web/src/components/settings/agent.surface.ts",
	],
});

export const about = define.area({
	id: "settings/about",
	label: "About: the version, the release channel and updates",
	roots: ["apps/web/src/components/settings/about"],
});
