// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** A fenced block in a message: its code, read from the drawn block when an action runs. */
export interface CodeBlockData {
	code: () => string;
	/** A one-line shell block the agent asks you to run. */
	command: string | null;
}

export const codeBlock = define.block<CodeBlockData>({
	id: "code",
	wrap: true,
	label: "Code",
	copyLabel: "Copy code",
	fold: "read",
	text: (d) => d.code(),
	command: (d) => d.command,
	source: () => ({ kind: "thread", item: "transcript" }),
	marks: [],
	states: { default: "block-code", phone: "block-code" },
	data: ["src/components/ai/message.tsx#MessageResponse"],
	words: {},
	why: {
		line: "A fenced block in a message copies as its code, and a one-line shell block can go to the terminal.",
		issue: 931,
	},
	tests: ["src/components/ai/message.test.tsx"],
});
