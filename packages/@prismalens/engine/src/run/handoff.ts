// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import {
	authorOf,
	type CanonicalEvent,
	eachPart,
	originOf,
	type SessionOpening,
	withoutSetAside,
} from "@prismalens/contracts/schemas";
import { RESULT_PREVIEW_CHARS } from "../adapter/acp-adapter.js";
import type { ReopenPath } from "../runner/acp-client.js";
import { fenceUntrusted, sanitizeUntrustedBlock } from "./fence.js";
import { plain, quoted, sentWords } from "./origin.js";

/** About 16k tokens: the budgeted part of a handoff, after what is always carried. */
export const HANDOFF_BUDGET_CHARS = 64_000;
/** What each reply or result gets before any gets more, so one long item cannot take the older ones' room. */
const FIRST_SHARE_CHARS = 1_500;
/** Less room than this is left empty: a shorter cut says nothing. */
const MIN_CUT_CHARS = 200;

export const RESTART_NOTE =
	"PrismaLens restarted while the previous session was working: its last command may or may not have completed. Check before relying on its effect.";

/** Where a handoff's full transcript is written, under the agent's working directory. */
export const HANDOFF_TRANSCRIPT_PATH = ".prismalens-handoff/transcript.md";

export interface HandoffInput {
	events: readonly CanonicalEvent[];
	accessLevel: AccessLevel;
	/** The agent the run was in, for the opening line. */
	from: string | null;
	afterRestart?: boolean;
	budgetChars?: number;
	/** A return to the agent's own session (#1168): only events after this `seq`, the one it last saw. */
	since?: number;
	/** The full note goes into the agent's own reopened session, which no longer holds what it was sent (#1168). */
	ownSession?: boolean;
}

export interface Handoff {
	/** The seed for the new session's first prompt. */
	text: string;
	/** The whole conversation, for the transcript file. */
	transcript: string;
	/** e.g. "the conversation, 2 messages, 3 agent turns and 9 tool calls". */
	carried: string;
	/** e.g. "the other 23 tool calls and the rest of 1 shortened item"; they stay in the transcript file. Null when nothing is left out. */
	omitted: string | null;
}

interface Call {
	id: string;
	name: string;
	args: Record<string, unknown>;
	result?: {
		ok: boolean;
		source: string;
		preview: string;
		error?: string | null;
		cut?: true;
	};
}

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

/** "a, b and c": the parts read as one phrase in the composer hint and the transcript. */
const list = (parts: string[]) =>
	parts.length < 2
		? (parts[0] ?? "")
		: `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

function callsOf(events: readonly CanonicalEvent[]): Call[] {
	const calls = new Map<string, Call>();
	for (const e of events) {
		if (e.kind === "agent_step")
			for (const c of e.toolCalls)
				calls.set(c.toolCallId, {
					id: c.toolCallId,
					name: c.name,
					args: c.args,
				});
		else if (e.kind === "tool_result") {
			const call = calls.get(e.result.toolCallId) ?? {
				id: e.result.toolCallId,
				name: e.result.name,
				args: {},
			};
			call.result = e.result;
			calls.set(call.id, call);
		}
	}
	return [...calls.values()];
}

const count = (n: number) => n.toLocaleString("en-US");
const indent = (text: string) => text.replace(/\n/g, "\n  ");

const RECORDED_CUT = ` … (cut when it was recorded: only the first ${count(RESULT_PREVIEW_CHARS)} characters were kept, and the full length is not known)`;

/** `text` with its own closing mark when `room` holds both, else its first characters, saying how many of how many they are. */
function shorten(
	text: string,
	room: number,
	{ indented = false, capped = false, lead = "" } = {},
): string {
	const lay = indented ? indent : (t: string) => t;
	const whole = `${lead}${lay(text)}${capped ? RECORDED_CUT : ""}`;
	if (whole.length <= room) return whole;
	const mark = (n: number) =>
		` … (cut: the first ${count(n)} of ${count(text.length)} ${capped ? "recorded characters" : "characters"})`;
	let left = room - lead.length - mark(text.length).length;
	let n = 0;
	// Never all of it: a capped text can fit where its closing mark does not.
	while (n < text.length - 1) {
		left -= lay(text.charAt(n)).length;
		if (left < 0) break;
		n++;
	}
	// Never half of a surrogate pair.
	const kept = text.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
	return `${lead}${lay(kept)}${mark(kept.length)}`;
}

function partsOf(c: Call): {
	head: string;
	lead: string;
	body: string;
	capped: boolean;
} {
	const head = `- ${c.name} ${c.result?.source ?? JSON.stringify(c.args)}`;
	if (!c.result)
		return { head, lead: "", body: "(no result recorded)", capped: false };
	const text = c.result.ok
		? c.result.preview
		: (c.result.error ?? c.result.preview);
	const capped = c.result.cut === true;
	return {
		head,
		lead: c.result.ok ? "" : "FAILED: ",
		body: capped ? text.replace(/…$/, "") : text,
		capped,
	};
}

/** The call with all that was recorded of its result. */
function renderCall(c: Call): string {
	const { head, lead, body, capped } = partsOf(c);
	return `${head}\n  ${lead}${indent(body)}${capped ? RECORDED_CUT : ""}`;
}

/** One reply or call of the note: whole, or shortened to at most `room` characters. */
interface Piece {
	whole: string;
	cut: (room: number) => string;
}

const replyPiece = (text: string): Piece => ({
	whole: `- ${text}`,
	cut: (room) => `- ${shorten(text, room - 2)}`,
});

const callPiece = (c: Call): Piece => ({
	whole: renderCall(c),
	cut: (room) => {
		const { head, lead, body, capped } = partsOf(c);
		const result = shorten(body, Number.POSITIVE_INFINITY, {
			indented: true,
			capped,
			lead,
		});
		const command = shorten(
			head,
			Math.max(Math.floor(room / 2), room - result.length - 3),
		);
		return `${command}\n  ${shorten(body, room - command.length - 3, { indented: true, capped, lead })}`;
	},
});

interface Section {
	text: string;
	carried: number;
	shortened: number;
}

const sectionCost = (heading: string, pieces: readonly Piece[]) =>
	pieces.length
		? pieces.reduce((n, p) => n + p.whole.length + 1, heading.length + 2)
		: 0;

/**
 * As many of `pieces`, newest first, as `room` holds with the heading and the
 * blank line after it. Each gets a first share; what is left then completes the newest.
 */
function fill(
	heading: string,
	pieces: readonly Piece[],
	room: number,
): Section {
	let left = room - heading.length - 2;
	const taken: { piece: Piece; chars: number }[] = [];
	for (const piece of pieces) {
		const want = Math.min(piece.whole.length, FIRST_SHARE_CHARS);
		const chars = Math.min(want, left - 1);
		if (chars < want && chars < MIN_CUT_CHARS) break;
		taken.push({ piece, chars });
		left -= chars + 1;
		if (chars < want) break;
	}
	if (!taken.length) return { text: "", carried: 0, shortened: 0 };
	for (const t of taken) {
		const more = Math.min(t.piece.whole.length - t.chars, left);
		t.chars += more;
		left -= more;
	}
	const lines = taken.map(({ piece, chars }) =>
		chars >= piece.whole.length ? piece.whole : piece.cut(chars),
	);
	return {
		text: `${heading}\n${lines.join("\n")}`,
		carried: taken.length,
		shortened: taken.filter((t) => t.chars < t.piece.whole.length).length,
	};
}

/**
 * The context a fresh session needs to carry on a run another session started.
 * The request, every user message and the permission with its denials are never
 * trimmed. A budget takes the failed calls, then the agent's replies and its other
 * calls by halves.
 */
export function buildHandoff(handed: HandoffInput): Handoff {
	const input = {
		...handed,
		events: withInboundSenders(withoutSetAside(handed.events)),
	};
	const { since } = input;
	const events =
		since === undefined
			? input.events
			: input.events.filter((e) => e.seq > since);
	const said = events
		.filter(
			(e): e is Extract<CanonicalEvent, { kind: "operator_message" }> =>
				e.kind === "operator_message",
		)
		.flatMap(eachPart);
	// PrismaLens's own notes (a restart, a limit's resume, a wake, a skip) are not the user's words (#981).
	const messages = said.filter((m) => authorOf(m) === "you");
	const fromThreads = said.filter((m) => authorOf(m) === "thread");
	const fromApps = said.filter((m) => authorOf(m) === "app");
	const fromPrs = said.filter(isPrUpdate);
	const own = said.filter((m) => authorOf(m) === "system" && !isPrUpdate(m));
	const restarts = own.filter((m) => m.via?.restart);
	const notes = own.filter((m) => !m.via?.restart);
	const asks = new Map<string, string>();
	const denials: string[] = [];
	for (const e of input.events) {
		if (since !== undefined && e.seq <= since && e.kind !== "permission_ask")
			continue;
		if (e.kind === "permission_ask")
			asks.set(e.askId, e.detail ? `${e.title} (${e.detail})` : e.title);
		else if (e.kind === "permission_answer" && e.outcome === "denied")
			denials.push(
				`${asks.get(e.askId) ?? e.title ?? "a tool call"}${e.reason ? `. Their reason: "${e.reason}"` : ""}`,
			);
	}
	const calls = callsOf(events).reverse();
	const failedCalls = calls.filter((c) => c.result && !c.result.ok);
	const otherCalls = calls.filter((c) => !c.result || c.result.ok);
	const turns = events
		.filter(
			(e): e is Extract<CanonicalEvent, { kind: "agent_step" }> =>
				e.kind === "agent_step" && e.text.trim().length > 0,
		)
		.reverse();

	const kept: string[] = [
		since === undefined && input.ownSession
			? `You are back in a thread you worked on earlier, but your session no longer holds what you were last sent. While you were away, ${input.from ?? "another agent"} carried it on; this note carries everything the thread holds. The full transcript is at ${HANDOFF_TRANSCRIPT_PATH}; read it for anything this note leaves out.`
			: since === undefined
				? `You are taking over a thread that ${input.from ?? "another agent"} started. Its session cannot be reopened here, so this note carries what it knew. The full transcript is at ${HANDOFF_TRANSCRIPT_PATH}; read it for anything this note leaves out.`
				: `You are back in a thread you worked on earlier. While you were away, ${input.from ?? "another agent"} carried it on; this note holds only what happened since your last turn. The full transcript is at ${HANDOFF_TRANSCRIPT_PATH}.`,
	];
	if (input.afterRestart) kept.push(RESTART_NOTE);
	kept.push(
		`## Permission\nThe run's level is ${input.accessLevel}. It is inherited: do not ask for more.${
			denials.length
				? `\nThe user denied:\n${denials.map((d) => `- ${d}`).join("\n")}`
				: ""
		}`,
	);
	kept.push(
		`## The user's messages${since === undefined ? ", oldest first, all of them" : " since your last turn, oldest first"}\n${
			messages.length
				? messages
						.map(
							(m, i) =>
								`${i + 1}. ${m.text}${m.delivered ? "" : " (never reached the agent)"}`,
						)
						.join("\n")
				: "(none)"
		}`,
	);
	if (restarts.length)
		kept.push(
			`## PrismaLens's messages after it restarted\n${restarts.map((m) => `- ${oneItem(m.text)}`).join("\n")}`,
		);
	if (notes.length)
		kept.push(
			`## PrismaLens's own messages\n${notes.map((m) => `- ${oneItem(m.text)}`).join("\n")}`,
		);

	let room = input.budgetChars ?? HANDOFF_BUDGET_CHARS;
	const take = (heading: string, pieces: readonly Piece[], limit = room) => {
		const section = fill(heading, pieces, limit);
		if (section.text) room -= section.text.length + 2;
		return section;
	};
	const failedOut = take(
		"## Tool calls that failed, newest first",
		failedCalls.map(callPiece),
	);
	const otherHeading = "## Other tool calls, newest first";
	const otherPieces = otherCalls.map(callPiece);
	// Each side is sure of half, and takes what the other does not need.
	const turnsOut = take(
		"## What the agent said, newest first",
		turns.map((t) => replyPiece(t.text.trim())),
		Math.max(
			Math.floor(room / 2),
			room - sectionCost(otherHeading, otherPieces),
		),
	);
	const otherOut = take(otherHeading, otherPieces);
	const sections = [failedOut, turnsOut, otherOut];
	// Never trimmed, like the user's own, but inside the fence: none of these senders is the user.
	const senders = [
		...(fromThreads.length ? ["other threads"] : []),
		...(fromPrs.length ? ["pull requests"] : []),
		...(fromApps.length ? ["connected apps"] : []),
	];
	const fenced = [
		...sentSection("Messages from other threads", fromThreads),
		...sentSection("Pull request updates", fromPrs),
		...sentSection("Messages from apps the user connected", fromApps),
		...sections.flatMap((x) => (x.text ? [x.text] : [])),
	];

	const carried = list([
		...(since === undefined ? ["the conversation"] : []),
		...(messages.length ? [plural(messages.length, "message")] : []),
		...(fromThreads.length
			? [plural(fromThreads.length, "thread message")]
			: []),
		...(fromPrs.length ? [plural(fromPrs.length, "pull request update")] : []),
		...(fromApps.length ? [plural(fromApps.length, "app message")] : []),
		...(denials.length ? [plural(denials.length, "denial")] : []),
		...(turnsOut.carried ? [plural(turnsOut.carried, "agent turn")] : []),
		...(failedOut.carried ? [plural(failedOut.carried, "failed call")] : []),
		...(otherOut.carried
			? [
					plural(
						otherOut.carried,
						failedOut.carried ? "other call" : "tool call",
					),
				]
			: []),
	]);
	const callsOut = failedOut.carried + otherOut.carried;
	const leftCalls = calls.length - callsOut;
	const leftTurns = turns.length - turnsOut.carried;
	const shortened = sections.reduce((n, x) => n + x.shortened, 0);
	const omittedParts = [
		...(leftCalls > 0
			? [`${callsOut ? "the other " : ""}${plural(leftCalls, "tool call")}`]
			: []),
		...(leftTurns > 0
			? [
					`${turnsOut.carried ? "the other " : ""}${plural(leftTurns, "agent turn")}`,
				]
			: []),
		...(shortened
			? [`the rest of ${plural(shortened, "shortened item")}`]
			: []),
	];
	const omitted = omittedParts.length ? list(omittedParts) : null;

	return {
		text: [
			...kept,
			...(fenced.length
				? [
						fenceUntrusted(
							"PREVIOUS SESSION",
							senders.length
								? `What ${list(senders)} sent, and what the previous session ran and said.`
								: "What the previous session ran and said.",
							sanitizeUntrustedBlock(fenced.join("\n\n")),
						),
					]
				: []),
			...(omitted
				? [`Left out of this note, but in the transcript: ${omitted}.`]
				: []),
		].join("\n\n"),
		transcript: renderTranscript(input.events),
		carried: carried || "nothing new",
		omitted,
	};
}

/** A list item's words, its later lines quoted: a note can hold another sender's, and none may open a heading. */
const oneItem = (text: string) => quoted(text).slice(2);

type Sent = Parameters<typeof originOf>[0];

/** A pull request update quotes comments anyone can write. */
const isPrUpdate = (m: Sent) => originOf(m).kind === "pr";

/** From before messages recorded their origin, only the inbound event says a delivery wasn't the user's. */
function withInboundSenders(
	events: readonly CanonicalEvent[],
): CanonicalEvent[] {
	const senders = new Map(
		events.flatMap((e) =>
			e.kind === "message_inbound"
				? [
						[
							e.messageId,
							{
								kind: e.source,
								...(e.from?.name ? { name: e.from.name.slice(0, 200) } : {}),
							},
						] as const,
					]
				: [],
		),
	);
	return events.map((e) => {
		if (e.kind !== "operator_message" || !e.messageId || e.origin) return e;
		const origin =
			originOf(e).kind === "person" ? senders.get(e.messageId) : undefined;
		return origin ? { ...e, origin } : e;
	});
}

const threadOf = (m: Sent) => plain(originOf(m).name ?? "") || "another thread";

/** Every message those senders sent, whole, each under who sent it; empty when they sent none. */
const sentSection = (
	heading: string,
	messages: readonly (Sent & { delivered: boolean })[],
): string[] =>
	messages.length
		? [
				`## ${heading}, oldest first\n${messages
					.map(
						(m) =>
							`${sentWords(originOf(m), m.text)}${m.delivered ? "" : "\n(never reached the agent)"}`,
					)
					.join("\n\n")}`,
			]
		: [];

/** A message under its sender's heading. Another sender's lines are quoted: none can open a heading. */
function transcriptMessage(m: Sent): string {
	switch (authorOf(m)) {
		case "you":
			return `## User\n${m.text}`;
		case "thread":
			return `## Message from ${threadOf(m)}\n${quoted(m.text)}`;
		case "app":
			return `## Message from ${plain(originOf(m).name ?? "") || "an app"}\n${sentWords(originOf(m), m.text)}`;
		case "system":
			return isPrUpdate(m)
				? `## Pull request update\n${sentWords(originOf(m), m.text)}`
				: `## PrismaLens\n${m.text}`;
	}
}

/** Every user message, agent turn and tool call in order, for the workspace file. */
export function renderTranscript(events: readonly CanonicalEvent[]): string {
	const calls = new Map(callsOf(events).map((c) => [c.id, c]));
	const out: string[] = ["# Previous session transcript"];
	const shown = new Set<string>();
	for (const e of withInboundSenders(events)) {
		if (e.kind === "operator_message")
			for (const m of eachPart(e)) out.push(transcriptMessage(m));
		else if (e.kind === "agent_step") {
			if (e.text.trim()) out.push(`## Agent\n${e.text}`);
			for (const c of e.toolCalls) {
				// An adapter re-announces a call once its command is known; write it once.
				if (shown.has(c.toolCallId)) continue;
				shown.add(c.toolCallId);
				const call = calls.get(c.toolCallId);
				if (call) out.push(renderCall(call));
			}
		} else if (e.kind === "error") out.push(`## Error\n${e.message}`);
	}
	return `${fenceUntrusted(
		"PREVIOUS SESSION TRANSCRIPT",
		"What the previous session ran and said, in order.",
		sanitizeUntrustedBlock(out.join("\n\n")),
	)}\n`;
}

/** About 8,000 tokens: the whole of a fresh session's summary (#1024). */
export const FRESH_SUMMARY_CHARS = 32_000;
const FRESH_MESSAGES = 3;
const PATH_KEYS = [
	"path",
	"file_path",
	"filePath",
	"abs_path",
	"file",
] as const;

/**
 * The record a fresh session starts from when the user chose "Start fresh with a
 * summary" (#1024): the last answer, files touched, open asks
 * and the last few messages each way. Built from PrismaLens's record; no model call.
 */
export function buildFreshSummary(input: {
	events: readonly CanonicalEvent[];
	from: string | null;
	budgetChars?: number;
	/** The line before the summary; a fork names its own (#1176). */
	opening?: string;
	/** What the summary left out, when it was not cut. */
	omitted?: string;
}): Handoff {
	const events = withInboundSenders(withoutSetAside(input.events));
	const answers = events.filter(
		(e): e is Extract<CanonicalEvent, { kind: "agent_step" }> =>
			e.kind === "agent_step" && e.text.trim().length > 0,
	);
	const sent = events
		.filter(
			(e): e is Extract<CanonicalEvent, { kind: "operator_message" }> =>
				e.kind === "operator_message",
		)
		.flatMap(eachPart)
		.filter((m) => m.text.trim());
	const said = sent.filter((m) => authorOf(m) === "you");
	const fromApps = sent.filter((m) => authorOf(m) === "app");
	const files = new Set<string>();
	for (const e of events)
		if (e.kind === "agent_step")
			for (const c of e.toolCalls)
				for (const k of PATH_KEYS)
					if (typeof c.args[k] === "string") files.add(c.args[k] as string);
	const asked = new Map<string, string>();
	for (const e of events) {
		if (e.kind === "permission_ask")
			asked.set(e.askId, e.detail ? `${e.title} (${e.detail})` : e.title);
		else if (e.kind === "permission_answer") asked.delete(e.askId);
	}
	const last = answers[answers.length - 1];
	const sections = [
		`## The agent's last answer\n${last ? last.text.trim() : "(none)"}`,
		...(files.size
			? [`## Files touched\n${[...files].map((f) => `- ${f}`).join("\n")}`]
			: []),
		...(asked.size
			? [
					`## Asks still open\n${[...asked.values()].map((a) => `- ${a}`).join("\n")}`,
				]
			: []),
		`## The last messages\n${[
			...said.slice(-FRESH_MESSAGES).map((m) => `User: ${m.text.trim()}`),
			...fromApps
				.slice(-FRESH_MESSAGES)
				.map((m) => sentWords(originOf(m), m.text.trim())),
			...answers.slice(-FRESH_MESSAGES).map((a) => `Agent: ${a.text.trim()}`),
		].join("\n\n")}`,
	];
	const opening =
		input.opening ??
		`You are continuing a conversation ${input.from ?? "an agent"} had in this workspace. It was restarted from a summary to save context, so details below are condensed. The full transcript is at ${HANDOFF_TRANSCRIPT_PATH}.`;
	const budget = (input.budgetChars ?? FRESH_SUMMARY_CHARS) - opening.length;
	const body = sanitizeUntrustedBlock(sections.join("\n\n"));
	const cut = body.length > budget;
	return {
		text: `${opening}\n\n${fenceUntrusted(
			"PREVIOUS SESSION",
			"A summary of the previous session.",
			cut ? `${body.slice(0, Math.max(0, budget - 40))}\n(cut to fit)` : body,
		)}`,
		transcript: renderTranscript(events),
		carried: list([
			"the last answer",
			...(files.size ? [plural(files.size, "file")] : []),
			...(asked.size ? [plural(asked.size, "open ask")] : []),
			"the last messages",
		]),
		omitted: cut
			? "the rest of the summary, cut to fit"
			: (input.omitted ?? "earlier detail; it stays in the transcript file"),
	};
}

/** The tail a reload's last replayed prompt must end with (#1168), whitespace collapsed. */
export function checkpointOf(text: string): string {
	return text.replace(/\s+/g, " ").trim().slice(-160);
}

/**
 * A reopened session still holds what it was last sent (#1168): its last replayed
 * user message ends with the checkpoint, and it replayed at least as many as it
 * answered. A rollback that keeps both is not detected.
 */
export function replayHolds(
	replayed: readonly string[],
	checkpoint: string | null,
	receipts: number,
): boolean {
	const last = replayed.at(-1);
	return (
		!!checkpoint &&
		last !== undefined &&
		replayed.length >= receipts &&
		checkpointOf(last).endsWith(checkpoint)
	);
}

/** What a new session was seeded with: a summary or the whole handoff, with what it carried. */
export interface SessionSeed {
	by: "summary" | "handoff";
	from: string | null;
	carried: string;
}

/** How a session opened (#1166), by `reopenPath`'s precedence; cause, agent and model are the caller's. */
export function sessionOpening(o: {
	reopen: ReopenPath | null;
	replayed: number;
	/** A fresh session that replaced a broken load. */
	fresh?: { from: string | null; carried: string } | null;
	seed?: SessionSeed | null;
	/** The model before a switch the session accepted. */
	modelFrom?: string | null;
	/** What a reopened session got of what it missed (#1168); `returnFailed` when a return opened fresh. */
	back?: {
		got: "delta" | "stale" | "unsent" | null;
		since?: number;
		from: string | null;
		carried: string;
		returnFailed?: string | null;
	} | null;
	/** A rewind whose fork was abandoned, and why (#1193). */
	forkFailed?: string | null;
	/** The agent no longer had the stored session, in its words (#1334 L3-04). */
	lost?: string | null;
}): Omit<SessionOpening, "cause" | "harness" | "model"> {
	const switched = o.modelFrom ? { modelFrom: o.modelFrom } : {};
	if (o.reopen === "fork") return { how: "fork", ...switched };
	if (o.reopen === "fresh" && o.forkFailed)
		return {
			how: "handoff",
			from: o.fresh?.from ?? null,
			carried: o.fresh?.carried ?? "",
			forkFailed: o.forkFailed,
		};
	const lost = o.lost ? { lost: o.lost } : {};
	if (o.reopen === "fresh" && o.lost && !o.back?.returnFailed)
		return {
			how: "handoff",
			from: o.fresh?.from ?? null,
			carried: o.fresh?.carried ?? "",
			...lost,
		};
	if (o.reopen === "fresh")
		return o.back?.returnFailed
			? {
					how: "handoff",
					from: o.fresh?.from ?? null,
					carried: o.fresh?.carried ?? "",
					returnFailed: o.back.returnFailed,
					...lost,
				}
			: {
					how: "load_broken",
					from: o.fresh?.from ?? null,
					carried: o.fresh?.carried ?? "",
				};
	if (o.reopen && o.back?.got)
		return {
			how: "return",
			from: o.back.from,
			carried: o.back.carried,
			...(o.back.got === "delta"
				? o.back.since !== undefined
					? { since: o.back.since }
					: {}
				: { full: o.back.got }),
			...switched,
		};
	if (o.reopen === "resume") return { how: "resume", ...switched };
	if (o.reopen === "load-marker" || o.reopen === "load-dedupe")
		return {
			how: "load",
			replay: o.reopen === "load-marker" ? "marker" : "dedupe",
			replayed: o.replayed,
			...switched,
		};
	if (o.seed?.by === "summary") return { how: "summary" };
	if (o.seed)
		return {
			how: "handoff",
			from: o.seed.from,
			carried: o.seed.carried,
			...(o.forkFailed ? { forkFailed: o.forkFailed } : {}),
		};
	return { how: "new" };
}
