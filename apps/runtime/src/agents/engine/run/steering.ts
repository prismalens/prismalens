// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The one message the agent has and has not read. */
export interface Given {
	id: string;
	/** Which hand-over of the turn this is: an answer to an earlier one is not this one's. */
	nth: number;
	/** The agent said it holds the message: unread until it says otherwise. */
	held: boolean;
	/** Claude Code's own id for it. */
	uuid?: string;
	/** A Send now wants it back; `read` when the agent read it since. */
	recalled?: "unread" | "read";
}

/** Where the messages that reach an agent inside a turn stand. */
export interface Steering {
	/** The turn messages may go into; null between turns and once it is being stopped. */
	turn: number | null;
	/** The agent works on the prompt: before its first sign it may hold no turn to put a message in. */
	atWork: boolean;
	given: Given | null;
	/** Read, and not yet stored as read. */
	read: string[];
}

export const NOT_STEERING: Steering = {
	turn: null,
	atWork: false,
	given: null,
	read: [],
};

/** How the agent tells that it read a message: Claude Code's own messages, or a model request's usage. */
export type Tells = "lifecycle" | "usage";

/** A sign from the agent about the message it was given. */
export type Sign =
	{ lifecycle: "queued" | "started"; uuid: string } | { usage: true };

/** What the agent said to the hand-over; null when the turn ended before it said anything. */
export type GiveAnswer = "injected" | "promptRequired" | "refused" | null;

/** A step's new state, and what is stored or told for it. */
export interface SteerStep {
	next: Steering;
	/** The agent holds this message, unread: stored so a restart does not count it as given. */
	took?: string;
	/** The agent read this message. */
	read?: string;
}

/** The prompt of a turn went out. */
export const begun = (s: Steering, turn: number): Steering => ({
	...s,
	turn,
	atWork: false,
});

/** The agent did something; null when that changes nothing. */
export const atWork = (s: Steering): Steering | null =>
	s.turn === null || s.atWork ? null : { ...s, atWork: true };

/** The turn is being stopped: nothing more goes in, and nothing read from here on is acted on. */
export const stopped = (s: Steering): Steering => ({ ...s, turn: null });

/** Whether the next waiting message may be handed to the agent now: one at a time, and none while a question is open. */
export const mayGive = (s: Steering, asking: boolean): boolean =>
	s.turn !== null && s.atWork && !s.given && !asking;

/** A message is handed to the agent, and it has said nothing of it yet. */
export const giving = (s: Steering, id: string, nth: number): Steering => ({
	...s,
	given: { id, nth, held: false },
});

/** A hand-over into `turn` could not be made: nothing more goes into that turn. */
export const gaveUp = (s: Steering, turn: number): Steering =>
	s.turn === turn ? { ...s, turn: null } : s;

function reads(s: Steering): SteerStep {
	const { given } = s;
	if (s.turn === null || !given) return { next: s };
	// A Send now wants it back: it is not acted on as read until that is settled.
	if (given.recalled)
		return { next: { ...s, given: { ...given, recalled: "read" } } };
	return {
		next: { ...s, given: null, read: [...s.read, given.id] },
		read: given.id,
	};
}

/** What a sign from the agent makes of the message it was given. */
export function afterSign(s: Steering, tells: Tells, sign: Sign): SteerStep {
	const { given } = s;
	if (!given) return { next: s };
	if ("usage" in sign)
		return tells === "usage" && given.held ? reads(s) : { next: s };
	if (tells !== "lifecycle") return { next: s };
	if (sign.lifecycle === "queued" && !given.uuid)
		return {
			next: { ...s, given: { ...given, uuid: sign.uuid, held: true } },
			...(given.held ? {} : { took: given.id }),
		};
	if (sign.lifecycle === "started" && sign.uuid === given.uuid) return reads(s);
	return { next: s };
}

/**
 * What the agent's answer to a hand-over makes of it. An agent that took it holds it unread when a
 * model request's usage is how it tells of reading; one that refused or wants a prompt of its own
 * gives it back, and nothing more goes into that turn.
 */
export function afterGive(
	s: Steering,
	gave: { nth: number; turn: number },
	tells: Tells,
	answer: GiveAnswer,
): SteerStep & { back?: string } {
	const { given } = s;
	if (given?.nth !== gave.nth || given.held || answer === null)
		return { next: s };
	if (answer === "injected")
		return tells === "usage"
			? { next: { ...s, given: { ...given, held: true } }, took: given.id }
			: { next: s };
	return { next: gaveUp({ ...s, given: null }, gave.turn), back: given.id };
}

/** A Send now asks for a message back. `free`: the agent has not read it, so the Send now may take it. */
export function recalled(
	s: Steering,
	id: string,
): { next: Steering; free: boolean } {
	if (s.read.includes(id)) return { next: s, free: false };
	const { given } = s;
	if (given?.id !== id) return { next: s, free: true };
	// Given and not yet held: the agent may be reading it.
	if (!given.held) return { next: s, free: false };
	return {
		next: { ...s, given: { ...given, recalled: given.recalled ?? "unread" } },
		free: true,
	};
}

/** That Send now did not stop the turn: the agent may read the message after all. */
export function kept(s: Steering, id: string): SteerStep {
	const { given } = s;
	if (given?.id !== id || !given.recalled) return { next: s };
	const { recalled: was, ...rest } = given;
	const next = { ...s, given: rest };
	return was === "read" ? reads(next) : { next };
}

/** A read message's row was written. */
export const stored = (s: Steering, id: string): Steering => ({
	...s,
	read: s.read.filter((r) => r !== id),
});

/**
 * The agent's turn ended. A message it held unread goes back to the queue; one it never told of
 * may have been read, and stays handed over.
 */
export function afterTurn(s: Steering): {
	next: Steering;
	back?: string;
	mayHaveRead?: string;
} {
	const { given } = s;
	const next = { ...s, turn: null, given: null };
	if (!given) return { next };
	return given.held
		? { next, back: given.id }
		: { next, mayHaveRead: given.id };
}
