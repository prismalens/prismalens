// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const incidents = define.area({
	id: "incidents",
	label: "Incidents: the queue, an incident's record and its investigations",
	roots: [
		"packages/frontend/src/routes/_authenticated/incidents",
		"packages/frontend/src/routes/_authenticated/investigations",
		"packages/frontend/src/components/incidents",
		"packages/frontend/src/components/ai",
		"packages/api/src/modules/incidents",
		"packages/api/src/modules/timeline",
		"packages/api/src/modules/impact",
		"packages/api/src/modules/recommendations",
		"packages/api/src/modules/fixes",
		"packages/api/src/modules/delivery",
		"packages/api/src/modules/overlay",
	],
});

export const run = define.area({
	id: "incidents/run",
	label: "An investigation's run page: its tools, its report and retries",
	roots: ["packages/frontend/src/components/run"],
});

export const investigation = define.area({
	id: "incidents/investigation",
	label: "An investigation's transcript and messages",
	roots: [
		"packages/frontend/src/components/investigation",
		"packages/api/src/modules/investigations",
	],
});

export const analytics = define.area({
	id: "incidents/analytics",
	label: "Incident analytics",
	roots: ["packages/frontend/src/components/incidents/analytics"],
});
