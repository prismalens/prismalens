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
		"packages/api/src/modules/push",
	],
	data: [
		"attention.events",
		"threads.start",
		"src/components/attention/current-event.ts#currentEvent",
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
		marks: ["agentReady"],
	},
	why: {
		line: "Home is one question that names its project, and the composer. Nothing lists threads under it: the sidebar marks what waits, failed or finished unread.",
		issue: 1101,
	},
	tests: [
		"src/components/attention/current-event.test.ts",
		"src/components/home/HomeComposer.agent-ready.test.tsx",
		"e2e/journeys/home-composer.spec.ts",
		"e2e/journeys/thread-list-more.spec.ts",
	],
});
