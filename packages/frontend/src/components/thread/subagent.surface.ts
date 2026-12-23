// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const subagentNode = defineSurface({
	id: "subagent.node",
	label: "Sub-agent actions",
	menus: { context: ["subagent.open", "subagent.copyTitle"] },
	states: { default: "subagent-node", phone: "subagent-node" },
	marks: ["status"],
	data: [
		"investigations.subagentEvents",
		"src/lib/subagents.ts#deriveSubagents",
	],
	words: { marks: ["run"] },
	why: {
		line: "Each sub-agent shows its title, state and last step as one row that opens its own view.",
		issue: 1025,
	},
	tests: ["src/components/thread/Subagents.test.tsx"],
});

/** A sub-agent's pane head: right-click and the menu keys. */
export const subagentPane = defineSurface({
	id: "subagent.pane",
	label: "Sub-agent actions",
	menus: { context: ["subagent.continue", "subagent.copyTitle"] },
	states: { default: "subagent-pane-ended", phone: "subagent-pane-ended" },
	marks: ["status"],
	data: [
		"investigations.subagentEvents",
		"threads.continueSubagent",
		"src/lib/api/hooks/use-subagent-events.ts#useSubagentEvents",
		"src/components/thread/ContinueSubagentDialog.tsx#ContinueSubagentDialog",
	],
	words: { marks: ["run"] },
	why: {
		line: "A sub-agent runs inside its agent's session and takes no messages, so going on with it starts a new thread from its record.",
		issue: 1334,
	},
	tests: ["src/components/thread/SubagentContinue.test.tsx"],
});
