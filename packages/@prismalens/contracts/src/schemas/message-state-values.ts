// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the thread page reads these without loading a schema (#1130).

/**
 * What happened to a message after it was sent (#1334): the states, the moves between them,
 * why one waits, why one is refused, and the words for each. Declared here and nowhere else.
 */

/**
 * waiting: in the thread's queue, the agent doesn't have it. handed_over: on its way or there,
 * stored before the call. read: a model request held it. unsure: it may or may not have reached
 * the model. not_sent: it never will. taken_back: withdrawn before hand-over.
 */
export const MESSAGE_STATES = [
	"waiting",
	"handed_over",
	"read",
	"unsure",
	"not_sent",
	"taken_back",
] as const;
export type MessageState = (typeof MESSAGE_STATES)[number];

interface MessageMoveRule {
	from: readonly MessageState[];
	to: MessageState;
}

/**
 * Every change of state there is. `give_back` needs the agent's word that the message is unused, or
 * PrismaLens's own knowledge, in the process that made the hand-over, that it never began to write it.
 */
export const MESSAGE_MOVES = {
	hand_over: { from: ["waiting"], to: "handed_over" },
	give_back: { from: ["handed_over"], to: "waiting" },
	prove_read: { from: ["handed_over", "unsure"], to: "read" },
	lose_proof: { from: ["handed_over"], to: "unsure" },
	/** A cut turn runs again, and tells its agent this message once more. */
	hand_again: { from: ["unsure"], to: "handed_over" },
	prevent: { from: ["waiting", "handed_over"], to: "not_sent" },
	take_back: { from: ["waiting"], to: "taken_back" },
	undo_take_back: { from: ["taken_back"], to: "waiting" },
} as const satisfies Record<string, MessageMoveRule>;
export type MessageMove = keyof typeof MESSAGE_MOVES;

/** The state `move` leads to, or null when the message isn't where that move starts. */
export function moveMessage(
	state: MessageState,
	move: MessageMove,
): MessageState | null {
	const rule: MessageMoveRule = MESSAGE_MOVES[move];
	return rule.from.includes(state) ? rule.to : null;
}

/** soon: as early as it can while the work goes on. after: when the turn ends. interrupt: stops the step first. */
export const MESSAGE_HOWS = ["soon", "after", "interrupt"] as const;
export type MessageHow = (typeof MESSAGE_HOWS)[number];

/** What is known about a hand-over besides its state. */
export interface HandOverFacts {
	state: MessageState;
	turnEnded: boolean;
	/** The agent took a further step after it took the message. */
	wentOn: boolean;
	/** The message was a slash command, and it ran. */
	commandRun: boolean;
	/** This agent can show that it read a message or went on after it. */
	canShowProgress: boolean;
}

/** The move a turn's end makes: only a message its agent could have shown progress on, and didn't, turns unsure. */
export function moveAtTurnEnd(
	f: Omit<HandOverFacts, "turnEnded">,
): MessageMove | null {
	if (f.state !== "handed_over") return null;
	if (f.wentOn || f.commandRun || !f.canShowProgress) return null;
	return "lose_proof";
}

/** Whether nothing more is expected for this message. Late proof or an undo then shows as a later change. */
export function isMessageFinal(f: HandOverFacts): boolean {
	if (f.state === "waiting") return false;
	if (f.state !== "handed_over") return true;
	return f.commandRun || (f.turnEnded && (f.wentOn || !f.canShowProgress));
}

export const MESSAGE_ACTIONS = [
	"edit",
	"take_back",
	"send_now",
	"sooner",
	"send_again",
	"copy",
	"dismiss",
	"undo",
] as const;
export type MessageAction = (typeof MESSAGE_ACTIONS)[number];

/** The actions a calling agent has too; the rest are a person's, on the screen. */
export const RECEIPT_ACTIONS = [
	"edit",
	"take_back",
	"send_now",
	"sooner",
	"send_again",
] as const satisfies readonly MessageAction[];
export type ReceiptAction = (typeof RECEIPT_ACTIONS)[number];

/** The most a message in this state allows; who asks and the thread's pause can only take away. */
export function messageActions(f: {
	state: MessageState;
	how: MessageHow;
	wentOn: boolean;
}): MessageAction[] {
	switch (f.state) {
		case "waiting":
			return [
				"edit",
				"take_back",
				"send_now",
				...(f.how === "after" ? (["sooner"] as const) : []),
			];
		case "handed_over":
			return f.wentOn ? ["send_again"] : [];
		case "read":
			return [];
		case "unsure":
			return ["send_again", "dismiss"];
		case "not_sent":
			return ["send_again", "copy", "dismiss"];
		case "taken_back":
			return ["undo"];
	}
}

/** What the sentences below are filled with. Names and times come ready to show. */
export interface MessageWordFacts {
	/** The agent's name, such as Claude. */
	agent: string;
	/** Who reads the sentence: the person at the screen, or the agent that sent the message. */
	reader: "person" | "caller";
	/** The sending connection's name, for the person. */
	sender?: string;
	/** When a usage limit ends. */
	until?: string;
	/** How many messages go first. */
	ahead?: number;
	/** Who stopped the turn, when it wasn't the person. */
	stoppedBy?: string;
	/** When it was read or the agent went on. */
	at?: string;
}
type Words = (f: MessageWordFacts) => string;

const forReader =
	(person: string, caller: string): Words =>
	(f) =>
		f.reader === "person" ? person : caller;
const senderAs = (f: MessageWordFacts): string =>
	f.reader === "caller" ? "this connection" : (f.sender ?? "the sender");
const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Why a connection may not act on this thread, whether it is sending now or its message already waits. */
const AUTHORITY_WORDS = {
	revoked: (f) => sentence(`${senderAs(f)} no longer has access`),
	expired: (f) => sentence(`${senderAs(f)}'s access has ended`),
	scope: (f) => sentence(`${senderAs(f)} may view threads, not send to them`),
	project: (f) => sentence(`${senderAs(f)} may not work in this project`),
	above_limit: (f) =>
		`This thread runs at a higher level than ${senderAs(f)} may use`,
	origin_refused: (f) =>
		f.reader === "caller"
			? "The person hasn't allowed calls from where this one came"
			: `You haven't allowed ${senderAs(f)} from where this came`,
} as const satisfies Record<string, Words>;
const limitReached: Words = (f) =>
	sentence(`${senderAs(f)} is at its limit of running threads`);

interface WaitingReasonRow {
	/** Only the person can move it on: a caller's wait returns early, though the message isn't final. */
	needsPerson: boolean;
	words: Words;
}
const held = (words: Words): WaitingReasonRow => ({ needsPerson: true, words });
const passing = (words: Words): WaitingReasonRow => ({
	needsPerson: false,
	words,
});

/** Why a message waits. */
export const WAITING_REASONS = {
	writing: passing((f) => `${f.agent} is writing`),
	busy_tool: passing((f) => `${f.agent} is editing files`),
	no_steer: passing((f) => `${f.agent} takes messages between turns`),
	/** Sent now to a turn that takes messages: it goes in once that cuts nothing off. */
	next_step: passing((f) => `Goes to ${f.agent} at its next step`),
	after_turn: passing(
		forReader(
			"Waits for this turn, as you chose",
			"Waits for this turn to end, as asked",
		),
	),
	person: held(
		forReader(
			"Waiting for your answer above",
			"Waiting for the person to answer a question",
		),
	),
	preparing: passing(() => "Getting the folder ready"),
	paused: held(
		forReader(
			"Waits until you press Continue",
			"The thread is stopped until the user presses Continue",
		),
	),
	usage_limit: passing((f) =>
		f.until ? `At the usage limit until ${f.until}` : "At the usage limit",
	),
	behind: passing((f) =>
		f.ahead === undefined
			? "Behind others"
			: `Behind ${f.ahead} other${f.ahead === 1 ? "" : "s"}`,
	),
	revoked: held(AUTHORITY_WORDS.revoked),
	expired: held(AUTHORITY_WORDS.expired),
	scope: held(AUTHORITY_WORDS.scope),
	project: held(AUTHORITY_WORDS.project),
	above_limit: held(AUTHORITY_WORDS.above_limit),
	origin_refused: held(AUTHORITY_WORDS.origin_refused),
	limit_reached: passing(limitReached),
} as const satisfies Record<string, WaitingReasonRow>;
export type WaitingReason = keyof typeof WAITING_REASONS;

/** Why nobody can say whether a message was read. */
export const UNSURE_REASONS = {
	stopped: (f) =>
		`May not have been read: ${
			f.stoppedBy
				? `${f.stoppedBy} stopped it`
				: f.reader === "person"
					? "you stopped it"
					: "the turn was stopped"
		}`,
	no_sign: () =>
		"May not have been read: the turn ended without a sign it was read",
	restarted: () => "May not have been read: PrismaLens restarted",
	/** This agent keeps an unread message in its own session after a Stop. */
	kept: (f) =>
		`${f.agent} kept this and may read it with ${
			f.reader === "person" ? "your" : "the"
		} next message`,
} as const satisfies Record<string, Words>;
export type UnsureReason = keyof typeof UNSURE_REASONS;

/** Why a message never reached the agent. A model that declines to act has read it. */
export const NOT_SENT_REASONS = {
	agent_refused: (f) => `Not sent: ${f.agent}'s program refused it`,
	thread_removed: () => "Not sent: the thread was removed",
} as const satisfies Record<string, Words>;
export type NotSentReason = keyof typeof NOT_SENT_REASONS;

/** Messages that may wait in one thread; the next is refused. */
export const MAX_WAITING_MESSAGES = 20;

/** Why a send is refused before any message exists. */
export const SEND_REFUSALS = {
	...AUTHORITY_WORDS,
	limit_reached: limitReached,
	thread_settled: () =>
		"This thread is settled. Send with reopen: true to bring it back",
	queue_full: () =>
		`${MAX_WAITING_MESSAGES} messages already wait in this thread`,
	daily_cap: () => "Today's limit on calls is used up",
	request_id_conflict: () =>
		"This requestId was already used with other arguments. Use a new one",
} as const satisfies Record<string, Words>;
export type SendRefusal = keyof typeof SEND_REFUSALS;

/** Why an edit or a take-back is refused: the hand-over came first. */
export const MESSAGE_CHANGE_REFUSALS = {
	too_late: (f) => `Too late, it's on its way to ${f.agent}`,
} as const satisfies Record<string, Words>;
export type MessageChangeRefusal = keyof typeof MESSAGE_CHANGE_REFUSALS;

/** Each state's name: the word a mark carries on hover and to a screen reader. */
export const MESSAGE_STATE_WORD: Record<MessageState, string> = {
	waiting: "Waiting",
	handed_over: "Handed over",
	read: "Read",
	unsure: "May not have been read",
	not_sent: "Not sent",
	taken_back: "Taken back",
};

/** The sentence for a message its agent has. The other states say their reason instead. */
export function handedOverLine(
	progress: "none" | "went_on" | "command_run" | "read",
	f: Pick<MessageWordFacts, "agent" | "at">,
): string {
	switch (progress) {
		case "none":
			return `Handed to ${f.agent}. Not confirmed read yet`;
		case "went_on":
			return `${f.agent} has gone on since taking this${f.at ? `, ${f.at}` : ""}. It can't confirm reading`;
		case "command_run":
			return "Command run";
		case "read":
			return f.at ? `Read ${f.at}` : "Read";
	}
}

/** What the screen says before PrismaLens has answered a send. */
export const UNANSWERED_SEND_WORDS = {
	sending: "Sending",
	unreachable: "Not confirmed yet. PrismaLens can't be reached",
} as const;
