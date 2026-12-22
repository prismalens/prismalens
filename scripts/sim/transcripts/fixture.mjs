// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// An invented conversation in the shape `readThread` returns, holding every state a replay can stop
// at. Nothing here comes from a real transcript.

const START = Date.parse("2026-01-05T09:00:00.000Z");
const at = (/** @type {number} */ s) =>
	new Date(START + s * 1000).toISOString();

let ordinal = 0;
/** One stored item: its run, type, start and end in seconds from the thread's start, and own fields. */
const item = (
	/** @type {string | null} */ runId,
	/** @type {string} */ type,
	/** @type {number} */ from,
	/** @type {number | null} */ to,
	/** @type {Record<string, unknown>} */ fields = {},
) => {
	ordinal += 1;
	const { native, status, ...own } = fields;
	return {
		id: `item-${ordinal}`,
		runId,
		type,
		ordinal,
		status: status ?? (to === null ? "running" : "completed"),
		startedAt: at(from),
		completedAt: to === null ? null : at(to),
		nativeItemRef: native ? { nativeId: native } : null,
		...own,
	};
};

const logLines = Array.from(
	{ length: 240 },
	(_, i) =>
		`09:00:${String(i % 60).padStart(2, "0")} tea-shop kettle=${i % 4} ${i % 17 === 0 ? "WARN slow boil" : "ok"} order=${1000 + i}`,
).join("\n");

const helperItems = [
	item(null, "user_message", 41, 41, { text: "Count the slow kettles." }),
	item(null, "assistant_message", 42, 43, { text: "Reading the kettle log." }),
	item(null, "command_execution", 43, 47, {
		input: "grep -c WARN kettle.log",
		description: "Count slow boils",
		output: "15",
	}),
	item(null, "subagent", 47, 52, {
		subagentId: "sub-inner",
		childThreadId: "helper-inner",
		title: "Check one kettle",
		prompt: "Look at kettle 0 only.",
	}),
	item(null, "assistant_message", 53, 54, {
		text: "Kettle 0 boiled slowly 15 times.",
	}),
];
const innerItems = [
	item(null, "assistant_message", 48, 51, {
		text: "Kettle 0 needs descaling.",
	}),
];

/** @returns {import("./recording.mjs").SourceThread} */
export function fixtureThread() {
	return {
		thread: {
			id: "fixture-tea-shop",
			title: "Slow kettles in the tea shop",
			agent: "claudeAgent",
			model: null,
			createdAt: at(0),
			updatedAt: at(400),
		},
		runs: [
			{ id: "run-1", status: "completed" },
			{ id: "run-2", status: "completed" },
			{ id: "run-3", status: "failed" },
			{ id: "run-4", status: "interrupted" },
		],
		items: structuredClone([
			item("run-1", "user_message", 0, 0, {
				text: "Orders at the tea shop are slow this morning. Find out why.",
				inputIntent: "turn_start",
			}),
			item("run-1", "reasoning", 1, 3, {
				text: "The kettles are the likeliest cause, so I start with their log.",
			}),
			item("run-1", "assistant_message", 3, 6, {
				text: "I'll read the kettle log and the order queue side by side.",
			}),
			item("run-1", "command_execution", 6, 20, {
				input: "cat kettle.log",
				description: "Read the kettle log",
				output: logLines,
			}),
			item("run-1", "dynamic_tool", 7, 9, {
				toolName: "Read",
				input: { file_path: "orders/queue.ts" },
				output: "export const queue = [];",
			}),
			item("run-1", "command_execution", 8, 12, {
				input: "ls orders/archive",
				description: "List the archive",
				output: "ls: orders/archive: No such file or directory",
				status: "failed",
			}),
			item("run-1", "todo_list", 21, 21, {
				steps: [
					{ id: "1", text: "Count the slow boils", status: "running" },
					{ id: "2", text: "Fix the pour rate", status: "pending" },
				],
			}),
			item("run-1", "user_message", 30, 30, {
				text: "Check the pour rate too, please.",
				inputIntent: "steer",
			}),
			item("run-1", "assistant_message", 32, 38, {
				text: "I'll send a helper to count, and look at the pour rate myself.",
			}),
			item("run-1", "subagent", 40, 55, {
				subagentId: "sub-helper",
				childThreadId: "helper",
				title: "Count slow kettles",
				prompt: "Count the slow kettles.",
			}),
			item("run-1", "assistant_message", 56, 60, {
				text: "One kettle needs descaling, and the pour rate is set too low.",
			}),
			item("run-1", "checkpoint", 61, 61, { files: [] }),
			item("run-2", "user_message", 100, 100, {
				text: "Fix the pour rate.",
				inputIntent: "turn_start",
			}),
			item("run-2", "compaction", 101, 104, {
				beforeTokenCount: 150_000,
				afterTokenCount: 12_000,
			}),
			item("run-2", "command_execution", 105, 125, {
				native: "native-restart",
				input: "systemctl restart kettle",
				description: "Restart the kettle service",
				output: "restarted",
			}),
			item("run-2", "approval_request", 106, 120, {
				native: "native-restart",
				requestKind: "command",
				prompt: "Restart the kettle service",
				options: [],
				decision: "accept",
			}),
			item("run-2", "user_input_request", 126, 140, {
				questions: [
					{
						id: "q1",
						header: "Rate",
						question: "Which pour rate should I set?",
						options: [
							{ label: "Fast", description: "Pours in two seconds" },
							{ label: "Gentle", description: "Pours in five seconds" },
						],
						multiSelect: false,
					},
				],
				questionAnswer: { answers: { q1: "Gentle" } },
			}),
			item("run-2", "file_change", 141, 143, {
				fileName: "kettle/pour.ts",
				operation: "update",
				diffStr: "-export const seconds = 9;\n+export const seconds = 5;",
			}),
			item("run-2", "assistant_message", 144, 147, {
				text: "The pour rate is now five seconds.",
			}),
			item("run-3", "user_message", 200, 200, {
				text: "Now descale kettle 0.",
				inputIntent: "turn_start",
			}),
			item("run-3", "assistant_message", 201, 203, {
				text: "Starting the descaling cycle.",
			}),
			item("run-3", "error", 204, 204, {
				failure: {
					class: "provider_error",
					message: "The kettle controller closed the connection",
				},
				status: "failed",
			}),
			item("run-4", "user_message", 300, 300, {
				text: "Try the descaling once more.",
				inputIntent: "turn_start",
			}),
			item("run-4", "command_execution", 302, null, {
				input: "kettle descale 0",
				description: "Descale kettle 0",
				output: "heating",
			}),
			item("run-4", "run_interrupt_request", 320, 320, { message: "Stop" }),
		]),
		children: { helper: helperItems, "helper-inner": innerItems },
	};
}
