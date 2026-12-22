// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import test from "node:test";
import { fixtureThread } from "./fixture.mjs";
import { findPoint, STATES, toRecording } from "./recording.mjs";

const START = Date.parse("2026-01-05T09:00:00.000Z");
const iso = (seconds) => new Date(START + seconds * 1000).toISOString();
const CONTROLLER = "The kettle controller closed the connection";

/** A stored item of a hand-made thread; `to: null` is one that never ended. */
function item(runId, type, from, to, fields = {}) {
	return {
		id: `${runId}-${type}-${from}`,
		runId,
		type,
		ordinal: from,
		status: to === null ? "running" : "completed",
		startedAt: iso(from),
		completedAt: to === null ? null : iso(to),
		nativeItemRef: null,
		...fields,
	};
}
const user = (runId, at, text) => item(runId, "user_message", at, at, { text });
const said = (runId, at) =>
	item(runId, "assistant_message", at, at + 1, { text: "Looking." });
const failure = (runId, at) =>
	item(runId, "error", at, at, {
		status: "failed",
		failure: { class: "provider_error", message: CONTROLLER },
	});
const source = (runs, items) => ({
	thread: fixtureThread().thread,
	runs: Object.entries(runs).map(([id, status]) => ({ id, status })),
	items,
	children: {},
});

const turns = () => toRecording(fixtureThread()).recording.replay;
const kind = (frame) => frame.update?.sessionUpdate;
const updates = (turn, sessionUpdate) =>
	turn.frames
		.filter((frame) => kind(frame) === sessionUpdate)
		.map((frame) => frame.update);
const callId = (turn, title) =>
	updates(turn, "tool_call").find((call) => call.title === title)?.toolCallId;
const resultsOf = (turn, title) => {
	const id = callId(turn, title);
	return updates(turn, "tool_call_update").filter((u) => u.toolCallId === id);
};

test("a thread becomes a named recording with one turn per message, its ends and its skipped items", () => {
	const { recording, skipped } = toRecording(fixtureThread());
	const other = fixtureThread();
	other.thread.id = "fixture-other";

	assert.match(recording.name, /^rec-[0-9a-f]{12}$/);
	assert.equal(toRecording(fixtureThread()).recording.name, recording.name);
	assert.notEqual(toRecording(other).recording.name, recording.name);
	assert.equal(recording.title, "Slow kettles in the tea shop");
	assert.equal(
		recording.prompt,
		"Orders at the tea shop are slow this morning. Find out why.",
	);
	assert.deepStrictEqual(
		recording.replay.map((turn) => turn.message),
		[
			"Orders at the tea shop are slow this morning. Find out why.",
			"Check the pour rate too, please.",
			"Fix the pour rate.",
			"Now descale kettle 0.",
			"Try the descaling once more.",
		],
	);
	assert.equal(recording.prompt, recording.replay[0].message);
	assert.deepStrictEqual(
		recording.replay.map((turn) => turn.end),
		[
			"end_turn",
			"end_turn",
			"end_turn",
			{ error: { code: -32603, message: CONTROLLER } },
			"cancelled",
		],
	);
	assert.deepStrictEqual(skipped, { checkpoint: 1 });
});

test("messages are trimmed, cut, de-slashed, joined when unanswered, and a bare run says Continue.", () => {
	const { recording } = toRecording(
		source({ a: "completed", b: "completed", c: "completed" }, [
			user("a", 0, "  First thing.  "),
			user("a", 1, "Second thing."),
			said("a", 2),
			user("a", 4, "/deploy now"),
			said("a", 5),
			user("b", 10, "x".repeat(4001)),
			said("b", 11),
			said("c", 20),
		]),
	);

	assert.deepStrictEqual(
		recording.replay.map((turn) => turn.message),
		[
			"First thing.\n\nSecond thing.",
			"Run /deploy now",
			"x".repeat(4000),
			"Continue.",
		],
	);
});

test("an unanswered message of a failed or stopped run keeps its own turn, and only a run's last turn takes its failure", () => {
	const { recording } = toRecording(
		source({ a: "failed", b: "interrupted", c: "failed" }, [
			user("a", 0, "One"),
			failure("a", 1),
			user("b", 10, "Two"),
			user("c", 20, "Three"),
			said("c", 21),
			user("c", 30, "Four"),
			said("c", 31),
			failure("c", 33),
		]),
	);
	const error = { error: { code: -32603, message: CONTROLLER } };

	assert.deepStrictEqual(
		recording.replay.map((turn) => [turn.message, turn.end]),
		[
			["One", error],
			["Two", "cancelled"],
			["Three", "end_turn"],
			["Four", error],
		],
	);
});

test("replies and reasoning are chunks that join to the exact text, one message id per reply", () => {
	const first = turns()[0];
	const reply = updates(first, "agent_message_chunk");
	const thought = updates(first, "agent_thought_chunk");

	assert.equal(
		reply.map((chunk) => chunk.content.text).join(""),
		"I'll read the kettle log and the order queue side by side.",
	);
	assert.equal(reply.length > 1, true);
	assert.equal(new Set(reply.map((chunk) => chunk.messageId)).size, 1);
	assert.equal(typeof reply[0].messageId, "string");
	assert.equal(
		thought.map((chunk) => chunk.content.text).join(""),
		"The kettles are the likeliest cause, so I start with their log.",
	);
});

test("tools carry their kind, title, input and result, and overlap as they did", () => {
	const all = turns();
	const first = all[0];
	const calls = updates(first, "tool_call");
	const edit = updates(all[2], "tool_call").find((c) => c.kind === "edit");
	const titles = new Map(calls.map((c) => [c.toolCallId, c.title]));
	// A call's start and its final update; output deltas are not either.
	const timeline = first.frames
		.filter(
			(f) =>
				kind(f) === "tool_call" ||
				(kind(f) === "tool_call_update" &&
					["completed", "failed"].includes(f.update.status)),
		)
		.map((f) => [f.at, titles.get(f.update.toolCallId), f.update.status]);

	assert.deepStrictEqual(timeline, [
		[6000, "Read the kettle log", "in_progress"],
		[7000, "Read", "in_progress"],
		[8000, "List the archive", "in_progress"],
		[9000, "Read", "completed"],
		[12000, "List the archive", "failed"],
		[20000, "Read the kettle log", "completed"],
	]);
	assert.deepStrictEqual(
		calls.map((c) => [c.title, c.kind, c.rawInput]),
		[
			[
				"Read the kettle log",
				"execute",
				{ command: "cat kettle.log", description: "Read the kettle log" },
			],
			["Read", "read", { file_path: "orders/queue.ts" }],
			[
				"List the archive",
				"execute",
				{ command: "ls orders/archive", description: "List the archive" },
			],
		],
	);
	assert.equal(
		resultsOf(first, "Read")[0].content[0].content.text,
		"export const queue = [];",
	);
	assert.equal(
		resultsOf(first, "List the archive")[0].content[0].content.text,
		"ls: orders/archive: No such file or directory",
	);
	assert.equal(edit?.title, "Edit kettle/pour.ts");
});

test("output over 1500 characters arrives as terminal deltas and a final status with no content", () => {
	const thread = fixtureThread();
	const output = thread.items.find(
		(i) => i.description === "Read the kettle log",
	).output;
	const results = resultsOf(
		toRecording(thread).recording.replay[0],
		"Read the kettle log",
	);
	const deltas = results.slice(0, -1);
	const final = results.at(-1);

	assert.equal(deltas.length > 1, true);
	assert.equal(
		deltas.map((u) => u._meta?.terminal_output_delta?.data).join(""),
		output,
	);
	assert.equal(final.status, "completed");
	assert.equal(final.content, undefined);
});

test("an item outliving its turn finishes within it, and one a stop cut off never finishes", () => {
	const { recording } = toRecording(
		source({ a: "completed" }, [
			user("a", 0, "Start"),
			item("a", "command_execution", 1, 9, {
				input: "sleep 8",
				description: "Wait",
				output: "done",
			}),
			user("a", 5, "Also this"),
			said("a", 10),
		]),
	);
	const [before, after] = recording.replay;
	const stopped = turns()[4];

	assert.deepStrictEqual(
		before.frames
			.filter((f) => kind(f) === "tool_call_update")
			.map((f) => [f.at, f.update.status]),
		[[5000, "completed"]],
	);
	assert.deepStrictEqual(updates(after, "tool_call_update"), []);
	assert.deepStrictEqual(
		updates(stopped, "tool_call").map((c) => [c.title, c.status]),
		[["Descale kettle 0", "in_progress"]],
	);
	assert.deepStrictEqual(
		updates(stopped, "tool_call_update").filter((u) =>
			["completed", "failed"].includes(u.status),
		),
		[],
	);
});

test("a todo list is a plan and a compaction is bracketed by the token counts", () => {
	const all = turns();

	assert.deepStrictEqual(
		updates(all[0], "plan").map((plan) =>
			plan.entries.map((e) => [e.content, e.status]),
		),
		[
			[
				["Count the slow boils", "in_progress"],
				["Fix the pour rate", "pending"],
			],
		],
	);
	assert.deepStrictEqual(
		all[2].frames
			.filter((f) => ["usage_update", "compaction_update"].includes(kind(f)))
			.map((f) => [kind(f), f.update.used ?? f.update.status]),
		[
			["usage_update", 150000],
			["compaction_update", "in_progress"],
			["usage_update", 12000],
			["compaction_update", "completed"],
		],
	);
});

test("sub-agents are announced on their parent, play in their own session and go idle", () => {
	const thread = fixtureThread();
	// Untie the neighbouring times, so the order below does not rest on a tie rule.
	thread.children.helper[2].startedAt = iso(43.5);
	thread.children.helper[3].startedAt = iso(47.5);
	const second = toRecording(thread).recording.replay[1];
	const announced = updates(second, "subagent_update").filter(
		(u) => u.state.state === "running",
	);
	const [helper, inner] = announced.map((u) => u.sessionId);
	const name = (id) =>
		id === undefined
			? "main"
			: id === helper
				? "helper"
				: id === inner
					? "inner"
					: id;
	const order = second.frames
		.map((f) =>
			kind(f) === "subagent_update"
				? `${name(f.on)}: ${name(f.update.sessionId)} ${f.update.state.state}`
				: `${name(f.on)}: ${kind(f)}`,
		)
		.filter((line, i, lines) => line !== lines[i - 1]);

	assert.notEqual(helper, inner);
	assert.deepStrictEqual(
		announced.map((u) => [u.title, u.description]),
		[
			["Count slow kettles", "Count the slow kettles."],
			["Check one kettle", "Look at kettle 0 only."],
		],
	);
	assert.deepStrictEqual(order, [
		"main: agent_message_chunk",
		"main: helper running",
		"helper: agent_message_chunk",
		"helper: tool_call",
		"helper: tool_call_update",
		"helper: inner running",
		"inner: agent_message_chunk",
		"helper: inner idle",
		"helper: agent_message_chunk",
		"main: helper idle",
		"main: agent_message_chunk",
	]);
	assert.deepStrictEqual(
		updates(second, "subagent_update")
			.filter((u) => u.state.state === "idle")
			.map((u) => u.state.stopReason),
		["end_turn", "end_turn"],
	);
});

test("an approval asks about its own call and a question offers its options, each with its answer and wait", () => {
	const third = turns()[2];
	const asked = third.frames.filter((f) => f.ask);
	const elicited = third.frames.filter((f) => f.elicit);

	assert.deepStrictEqual(
		asked.map((f) => [
			f.at,
			f.ask.toolCall.toolCallId,
			f.ask.answer,
			f.ask.waitMs,
		]),
		[[6000, callId(third, "Restart the kettle service"), "approve", 14000]],
	);
	assert.deepStrictEqual(
		elicited.map((f) => [
			f.at,
			f.elicit.message,
			Object.keys(f.elicit.requestedSchema.properties),
			f.elicit.requestedSchema.properties.q1.oneOf.map((o) => o.const),
			f.elicit.answer,
			f.elicit.waitMs,
		]),
		[
			[
				26000,
				"Which pour rate should I set?",
				["q1"],
				["Fast", "Gentle"],
				{ q1: { options: ["Gentle"] } },
				14000,
			],
		],
	);
});

test("each stop state is found at its first point, and a recording without it gives null", () => {
	const { recording } = toRecording(fixtureThread());
	const { replay } = recording;
	const after = (turn, match) => ({
		turn,
		frame: replay[turn].frames.findIndex(match) + 1,
	});
	const end = (turn) => ({ turn, frame: replay[turn].frames.length + 1 });
	const plain = toRecording(
		source({ a: "completed" }, [user("a", 0, "Hello"), said("a", 1)]),
	).recording;

	assert.deepStrictEqual(
		Object.fromEntries(STATES.map((s) => [s, findPoint(recording, s)])),
		{
			tools: after(
				0,
				(f) => kind(f) === "tool_call" && f.update.title === "Read",
			),
			output: after(0, (f) => f.update?._meta?.terminal_output_delta),
			subagent: after(1, (f) => f.on !== undefined),
			ask: after(2, (f) => f.ask),
			question: after(2, (f) => f.elicit),
			failed: end(3),
			stopped: end(4),
		},
	);
	assert.deepStrictEqual(
		STATES.map((s) => findPoint(plain, s)),
		[null, null, null, null, null, null, null],
	);
});
