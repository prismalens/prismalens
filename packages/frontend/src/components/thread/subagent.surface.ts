// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const subagentNode = defineSurface({
	id: "subagent.node",
	label: "Sub-agent actions",
	menus: { context: ["subagent.open", "subagent.retry", "-", "subagent.copyTitle", "subagent.copyResult"] },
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
