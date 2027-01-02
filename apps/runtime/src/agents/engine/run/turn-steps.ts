// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	MessageCause,
	RunFailure,
	TurnUsage,
} from "@prismalens/wire/schemas";
import type { PromptPart } from "../runner/acp-client.js";
import {
	PROVIDER_RETRY_NOTE,
	retriesInTurn,
	retryDelayMs,
} from "./provider-failure.js";
import type { QueueTurnEnd } from "./run-thread.js";

/** How a turn ended: its stop reason and reported usage, or its error and the provider stop it was. */
export type TurnEnd =
	| { stop: string; forced?: true; usage?: TurnUsage }
	| { error: string; failure?: RunFailure; refused?: true; forced?: true };

/** The provider stops a turn waits out and sends again after. */
export type RetriedStop = "rate_limited" | "overloaded";

/** One prompt's answer, and what the run knew when it came. */
export interface Answered {
	end: TurnEnd;
	/** Which try of the turn this answers, from 1. */
	attempt: number;
	/** The provider stop an earlier try of this turn waited out. */
	retried?: RetriedStop;
	/** The prompt was a command's own turn. */
	command: boolean;
	/** The agent said or did something in this try. */
	responded: boolean;
	/** The run was stopped. */
	stopped: boolean;
	/** A Send now ended the turn. */
	interrupted: boolean;
	/** Why the run's level no longer holds; `unasked` when a call ran without its ask. */
	levelFailed: { message: string; unasked: boolean } | null;
	/** How the turn's last ask was refused, for an agent whose refusal ends its turn. */
	refusal: string | null;
	/** Background sub-agents are still at work. */
	awaitsSubagents: boolean;
	/** The agent runs on an API key. */
	keyed: boolean;
}

export type TurnStep =
	/** The turn is over. `cameThrough`: the retried stop it got past. */
	| {
			step: "end";
			end: TurnEnd;
			/** False while the agent may still be writing: no end snapshot is taken. */
			safeToWrite: boolean;
			/** The usage this turn is booked with, as the agent reported it; null when it is not booked. */
			books: { reported?: TurnUsage } | null;
			cameThrough?: RetriedStop;
	  }
	/** The same turn goes on with a message of PrismaLens's own. */
	| { step: "go_on"; text: string; cause: MessageCause; spent?: TurnUsage }
	/** The agent's turn ended while its sub-agents still work: they are followed first. */
	| { step: "follow_subagents"; spent?: TurnUsage }
	/** The provider stop is waited out and the message sent again as try `attempt`. */
	| {
			step: "retry";
			attempt: number;
			waitMs: number;
			stop: RetriedStop;
	  };

export const NO_ANSWER = "The agent stopped without an answer";

/** Sent once background sub-agents ended after the agent's turn did. */
export const SUBAGENTS_DONE_NOTE =
	"[PrismaLens] Your sub-agents have finished. Go on with their results.";

export const AUTH_REQUIRED = /authentication required|auth_required/i;

/** Sent when a refused ask ended the agent's turn, so it goes on without the action. */
export const refusedNote = (outcome: string): string =>
	`[PrismaLens] That action was refused: ${
		outcome === "denied"
			? "the person said no"
			: outcome === "timed_out"
				? "nobody answered in time"
				: "nobody is watching this run"
	}. It did not run. Go on without it.`;

/** What a turn does once a prompt is answered. */
export function afterAnswer(a: Answered): TurnStep {
	const { end } = a;
	// A turn that already failed keeps its own cause; the agent exiting also ends the stream.
	if (a.levelFailed && ("stop" in end || a.levelFailed.unasked))
		return {
			step: "end",
			end: { error: a.levelFailed.message },
			safeToWrite: "stop" in end && !end.forced,
			books: null,
		};
	if ("stop" in end) {
		const goesOn = !a.stopped && !a.interrupted;
		if (a.refusal && end.stop === "cancelled" && !end.forced && goesOn)
			return {
				step: "go_on",
				text: refusedNote(a.refusal),
				cause: "action_refused",
				...(end.usage ? { spent: end.usage } : {}),
			};
		if (end.stop === "end_turn" && goesOn && a.awaitsSubagents)
			return {
				step: "follow_subagents",
				...(end.usage ? { spent: end.usage } : {}),
			};
		if (end.stop === "end_turn" && !a.command && !a.stopped && !a.responded)
			return {
				step: "end",
				end: { error: NO_ANSWER },
				safeToWrite: true,
				books: null,
			};
		// A cancelled try says nothing about the provider: it is not recorded as gone through.
		const cameThrough =
			a.attempt > 1 && end.stop !== "cancelled" ? a.retried : undefined;
		return {
			step: "end",
			end,
			safeToWrite: !end.forced,
			books: end.usage ? { reported: end.usage } : {},
			...(cameThrough ? { cameThrough } : {}),
		};
	}
	// Claude Code and Codex answer a provider 401 with ACP's auth-required: with a key set, the key was rejected.
	const stop: RunFailure | undefined =
		end.failure ??
		(a.keyed && AUTH_REQUIRED.test(end.error)
			? { mode: "key_rejected" }
			: undefined);
	// An unclassified error may leave the agent still writing.
	if (!stop) return { step: "end", end, safeToWrite: false, books: null };
	const failure: RunFailure = { ...stop, attempt: a.attempt };
	const next = a.attempt + 1;
	if (a.stopped || !retriesInTurn(failure, next))
		return {
			step: "end",
			end: { ...end, failure },
			safeToWrite: !end.forced,
			books: null,
		};
	// A Send now ended the turn: its message goes next, and this one is not sent again.
	if (a.interrupted)
		return {
			step: "end",
			end: { stop: "cancelled" },
			safeToWrite: !end.forced,
			books: null,
		};
	return {
		step: "retry",
		attempt: next,
		waitMs: retryDelayMs(failure, next),
		stop: failure.mode as RetriedStop,
	};
}

/** What the turn does once the sub-agents it waited for are over. */
export function afterSubagents(
	rest: TurnEnd,
	levelFailed: string | null,
	spent: TurnUsage | undefined,
): Extract<TurnStep, { step: "end" | "go_on" }> {
	if (levelFailed)
		return {
			step: "end",
			end: { error: levelFailed },
			safeToWrite: true,
			books: null,
		};
	if (!("stop" in rest) || rest.stop === "cancelled")
		return { step: "end", end: rest, safeToWrite: !rest.forced, books: null };
	return {
		step: "go_on",
		text: SUBAGENTS_DONE_NOTE,
		cause: "subagents_done",
		...(spent ? { spent } : {}),
	};
}

/** The prompt a retry sends: the message again behind a note, a command alone as it was. */
export function retryPrompt(said: PromptPart[]): PromptPart[] {
	// A command turn is its own only text block; a note before it would break it.
	const command =
		said[0]?.type === "text" && said[0].text.trimStart().startsWith("/");
	return command
		? said
		: [{ type: "text", text: PROVIDER_RETRY_NOTE }, ...said];
}

/** A stop other than cancelled is the agent's receipt of the prompt; `cancelled` may mean it never went in. */
export const received = (end: TurnEnd): boolean =>
	"stop" in end && end.stop !== "cancelled";

/** One receipt holds at most this many message ids. */
const RECEIPT_IDS = 50;

/**
 * The receipts one received turn writes: the ids it carried, 50 to a receipt, the first
 * naming the shared instructions the turn carried; one for the instructions alone.
 */
export function receipts(
	ids: string[],
	instructions: string | undefined,
): { ids: string[]; instructions?: string }[] {
	const out: { ids: string[]; instructions?: string }[] = [];
	for (
		let i = 0;
		i < Math.max(ids.length, instructions ? 1 : 0);
		i += RECEIPT_IDS
	)
		out.push({
			ids: ids.slice(i, i + RECEIPT_IDS),
			...(i === 0 && instructions !== undefined ? { instructions } : {}),
		});
	return out;
}

/** How a turn ended for the queue's messages it carried. `sent` false: the prompt never began to go out. */
export const queueTurnEnd = (end: TurnEnd, sent: boolean): QueueTurnEnd => ({
	sent,
	outcome:
		"error" in end ? "failed" : end.stop === "cancelled" ? "stopped" : "done",
	...("error" in end && end.failure ? { failure: end.failure } : {}),
});

export type RunEnd =
	| { end: "failed"; turn: Extract<TurnEnd, { error: string }> }
	| { end: "cancelled" }
	| { end: "done"; stop: string };

/**
 * How the run ends, from its last turn. A Stop before the tools' summary wins over whatever that
 * turn said; one that lands while the summary is written still ends a failed turn as cancelled,
 * and leaves a turn the agent ended as it was.
 */
export function runEnd(
	last: TurnEnd,
	stopped: { beforeSummary: boolean; duringSummary: boolean },
): RunEnd {
	if (stopped.beforeSummary || ("error" in last && stopped.duringSummary))
		return { end: "cancelled" };
	if ("error" in last) return { end: "failed", turn: last };
	if (last.stop === "cancelled") return { end: "cancelled" };
	return { end: "done", stop: last.stop };
}
