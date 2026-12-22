// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const incidents = define.area({
	id: "incidents",
	label: "Incidents: an incident's record and its investigations",
	roots: [
		"packages/frontend/src/components/incidents",
		"packages/frontend/src/components/ai",
		"packages/api/src/modules/timeline",
	],
	data: [
		"src/components/incidents/run-facts.ts#runNumber",
		"src/components/incidents/run-facts.ts#runAccessLine",
	],
	words: {},
	why: {
		line: "What is left of a case's record: the run facts and message parts threads still borrow, until the removal retires the rest.",
		issue: 1526,
	},
	tests: [
		"src/components/incidents/run-facts.test.ts",
		"src/components/ai/message.test.tsx",
	],
});

export const run = define.area({
	id: "incidents/run",
	label: "Run status, tools and report details",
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
