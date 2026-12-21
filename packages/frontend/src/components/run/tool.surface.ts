// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A tool call's row: its opened body shows Copy and Open as buttons too. */
export const toolRow = defineSurface({
	id: "tool.row",
	label: "Tool actions",
	menus: {
		context: [
			"tool.toggle",
			"-",
			"tool.copyCommand",
			"tool.copyOutput",
			"tool.openFile",
		],
	},
	states: { default: "pl-row", phone: "pl-row" },
	marks: ["status"],
	data: [
		"investigations.eventFull",
		"src/components/run/run-steps.ts#deriveSteps",
	],
	words: {
		status: ["working", "failed", "waiting"],
		conditions: ["huge.log"],
	},
	why: {
		line: "Each tool call is one flat line with its verb and subject that opens to the command and output, with copy and open-file on it.",
		issue: 1101,
	},
	tests: [
		"src/components/run/StepCard.test.tsx",
		"e2e/journeys/thread-steps.spec.ts",
		"e2e/journeys/terminal-panel.spec.ts",
	],
});

/** A turn's folded tool line: the same toggle as a click, and every command at once. */
export const toolGroup = defineSurface({
	id: "tool.group",
	object: "toolGroup",
	label: "Tool actions",
	menus: { context: ["toolGroup.toggle", "-", "toolGroup.copyCommands"] },
	states: { default: "pl-row", phone: "pl-row" },
	marks: ["status"],
	data: [
		"investigations.openWindow",
		"investigations.windowPage",
		"src/components/run/run-steps.ts#deriveSteps",
	],
	words: {},
	why: {
		line: "A turn's tool calls fold into one line that counts what ran, what failed and what you denied, and opens to the steps.",
		issue: 1101,
	},
	tests: [
		"src/components/investigation/Transcript.test.tsx",
		"e2e/journeys/thread-watch.spec.ts",
	],
});
