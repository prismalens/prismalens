// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const home = define.area({
	id: "home",
	label: "Home: the composer and needs",
	roots: [
		"packages/frontend/src/routes/_authenticated/index.tsx",
		"packages/frontend/src/routes/_authenticated/events.tsx",
		"packages/frontend/src/components/home",
		"packages/frontend/src/components/attention",
		"packages/api/src/modules/attention",
		"packages/api/src/modules/events",
		"packages/api/src/modules/push",
	],
	data: [
		"attention.away",
		"attention.events",
		"threads.start",
		"src/components/home/AwayView.tsx#digestLines",
	],
	words: {
		status: [
			"approval",
			"question",
			"blocked",
			"failed",
			"limited",
			"working",
			"done",
			"stopped",
		],
		marks: ["agentReady", "away"],
	},
	why: {
		line: "Home is the composer first, then What changed since you were last here; / and /threads land on it, and the sidebar holds the needs queue.",
		issue: 1101,
	},
	tests: [
		"src/components/home/AwayView.test.tsx",
		"src/components/home/HomeComposer.agent-ready.test.tsx",
		"e2e/journeys/home-composer.spec.ts",
		"e2e/journeys/thread-list-more.spec.ts",
	],
});
