// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** The context breakdown as the lines it shows: one label and value per line. */
export interface ContextBreakdownData {
	lines: readonly string[];
}

export const contextBreakdownBlock = define.block<ContextBreakdownData>({
	id: "context.breakdown",
	label: "Context breakdown",
	copyLabel: "Copy breakdown",
	fold: "read",
	text: (d) => d.lines.join("\n"),
	marks: ["usage"],
	states: { default: "block-context", phone: "block-context" },
	data: [
		"investigations.getEvents",
		"src/lib/context-breakdown.ts#contextBreakdown",
		"src/lib/api/hooks/use-investigation-events.ts#useInvestigationEventsHistory",
	],
	words: {},
	why: {
		line: "The context meter opens a breakdown of what fills the agent's window, by category, so you can see what to drop before it compacts.",
		issue: 1101,
	},
	tests: [
		"src/components/thread/session/ContextMeter.test.tsx",
		"src/lib/context-breakdown.test.ts",
	],
});
