// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire/schemas";
import { COMMAND_LEAD } from "./prompt.js";
import type { TurnEnd } from "./turn-steps.js";

/** A compaction that is all the run does: it was asked for alone, or it failed. */
export const onlyCompacts = (
	compacted: TurnEnd | null,
	alone: boolean,
): boolean => !!compacted && ("error" in compacted || alone);

export type RunOpening =
	/** The compaction was the run; its end is the run's. */
	| "compacted"
	/** The queue gave nothing: taken back, paused or held since the run was asked for. */
	| "nothing"
	/** A message on a session that is reopened or seeded. */
	| "follow_up"
	/** The thread's first message. */
	| "first";

/** What a run says first, once any compaction it opens with is over and the queue was asked. */
export function runOpening(o: {
	/** The run follows an earlier one. */
	resumes: boolean;
	/** Its first message is the queue's next one. */
	opensFromQueue: boolean;
	onlyCompacts: boolean;
	/** The queue gave a message. */
	queued: boolean;
}): RunOpening {
	if (o.onlyCompacts) return "compacted";
	if (o.opensFromQueue && !o.queued) return "nothing";
	return o.resumes ? "follow_up" : "first";
}

/**
 * Whether the run asks the queue for another message: only after a turn the agent ended, and
 * never once it was stopped. A run whose opening claim found nothing ends; what comes later opens the next one.
 */
export const claimsNext = (
	last: TurnEnd,
	stopped: boolean,
	opened: RunOpening,
): boolean => "stop" in last && !stopped && opened !== "nothing";

export type MessagePrompts =
	/** One prompt carries the message and what PrismaLens adds to it. */
	| { as: "message"; text: string }
	/** A command is its turn's only text: what goes with it is a lead prompt before it, or nothing. */
	| { as: "command"; lead: string | null; command: string };

/** The prompts one message takes (#1024). */
export function messagePrompts(m: {
	/** The command the message is, or null for words. */
	command: string | null;
	/** The message as the agent receives it: its sender's line, then its quotes and references. */
	body: string;
	/** The text its quotes and references add. */
	addendum?: string;
	before: string[];
	after: string[];
	/** The prompt is wrapped in a frame of PrismaLens's own. */
	framed: boolean;
	files: boolean;
	/** The shared instructions still have to reach the session. */
	instructionsOwed: boolean;
}): MessagePrompts {
	if (!m.command)
		return {
			as: "message",
			text: [...m.before, m.body, ...m.after].join("\n\n"),
		};
	const extra = [...(m.addendum ? [m.addendum] : []), ...m.after];
	const leads =
		m.framed ||
		m.before.length > 0 ||
		extra.length > 0 ||
		m.files ||
		m.instructionsOwed;
	return {
		as: "command",
		lead: leads ? [...m.before, COMMAND_LEAD, ...extra].join("\n\n") : null,
		command: m.command,
	};
}

type OperatorRow = Extract<CanonicalEvent, { kind: "operator_message" }>;

/**
 * The rows written for the messages a prompt carried, once it went out or never will. One the
 * queue has again is not said until it goes.
 */
export function settledRows(
	rows: OperatorRow[],
	sent: boolean,
	/** The message the queue gave this run, until a turn that carried it has ended. */
	claimed: string | null,
): OperatorRow[] {
	return rows
		.filter((row) => sent || !row.messageId || row.messageId !== claimed)
		.map((row) => ({ ...row, delivered: sent }));
}
