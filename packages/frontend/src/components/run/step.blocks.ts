// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** A tool call's command line. */
export interface CommandData {
	command: string;
	/** A shell command, which Send to terminal may stage; other tools' calls are not. */
	shell: boolean;
}

/** What a tool call took in, or gave back. */
export interface ToolTextData {
	text: string;
}

export const commandBlock = define.block<CommandData>({
	id: "command",
	label: "Command",
	copyLabel: "Copy command",
	fold: "work",
	text: (d) => d.command,
	command: (d) => (d.shell ? d.command : null),
	source: () => ({ kind: "thread", item: "tool_output" }),
	marks: [],
	states: { default: "block-command", phone: "block-command" },
	data: ["src/components/run/run-steps.ts#deriveSteps"],
	words: {},
	why: {
		line: "A tool call's command line copies as typed, and a shell command can be staged in the terminal.",
		issue: 931,
	},
	tests: [
		"src/components/run/StepCard.test.tsx",
		"e2e/journeys/terminal-panel.spec.ts",
	],
});

export const toolInputBlock = define.block<ToolTextData>({
	id: "tool.input",
	label: "Tool input",
	copyLabel: "Copy input",
	fold: "work",
	text: (d) => d.text,
	source: () => ({ kind: "thread", item: "tool_output" }),
	marks: [],
	states: { default: "block-tool-output", phone: "block-tool-output" },
	data: ["src/components/run/run-steps.ts#deriveSteps"],
	words: {},
	why: {
		line: "What a tool call took in shows under its line, and Copy takes it.",
		issue: 1101,
	},
	tests: ["src/components/run/StepCard.body.test.tsx"],
});

export const toolOutputBlock = define.block<ToolTextData>({
	id: "tool.output",
	label: "Tool output",
	copyLabel: "Copy output",
	fold: "work",
	text: (d) => d.text,
	source: () => ({ kind: "thread", item: "tool_output" }),
	marks: [],
	states: { default: "block-tool-output", phone: "block-tool-output" },
	data: [
		"investigations.eventFull",
		"src/components/run/run-steps.ts#deriveSteps",
	],
	words: { conditions: ["huge.log"] },
	why: {
		line: "What a tool call gave back shows under its line, wraps, copies and stays collapsed when it is huge.",
		issue: 1101,
	},
	tests: ["src/components/kit/ToolLine.test.tsx"],
});

export const toolChangeBlock = define.block<ToolTextData>({
	id: "tool.change",
	label: "Edit",
	copyLabel: "Copy change",
	fold: "work",
	text: (d) => d.text,
	source: () => ({ kind: "thread", item: "tool_output" }),
	marks: [],
	states: { default: "block-tool-output", phone: "block-tool-output" },
	data: ["src/components/run/run-steps.ts#deriveSteps"],
	words: {},
	why: {
		line: "An opened edit shows the lines it took out and put in, and Copy takes them.",
		issue: 1101,
	},
	tests: ["src/components/run/StepCard.body.test.tsx"],
});

/** A failed call's output: what it wrote to stderr, or the last of its log. */
export const logTailBlock = define.block<ToolTextData>({
	id: "log.tail",
	label: "Error output",
	copyLabel: "Copy output",
	fold: "work",
	text: (d) => d.text,
	source: () => ({ kind: "thread", item: "tool_output" }),
	marks: ["run"],
	states: { default: "block-log-tail", phone: "block-log-tail" },
	data: ["src/components/run/run-steps.ts#deriveSteps"],
	words: {},
	why: {
		line: "A failed call's output shows what it wrote to stderr, or the last of its log, under a name in the danger colour.",
		issue: 1101,
	},
	tests: ["src/components/run/StepCard.body.test.tsx"],
});
