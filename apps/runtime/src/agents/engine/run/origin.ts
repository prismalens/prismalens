// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageOrigin, MessagePart } from "@prismalens/wire";
import { commandLine } from "./prompt.js";

/** A message for the agent and who sent it. `origin` is required, so no caller can forget it (#1334 L12). */
export interface OutgoingMessage {
	text: string;
	origin: MessageOrigin;
	/** A batch's messages, each with its own sender. */
	parts?: MessagePart[];
	/** `text` is a whole prompt as it was sent before, its sender's line included. */
	asSent?: boolean;
	/** Who chose Send now for it while it waited. */
	nowBy?: MessageOrigin;
	/** When it was written, and last changed by the person, for one that waited. */
	waited?: { since: string; edited?: string };
	/** PrismaLens's own words, there only to start the turn: the agent reads them as they are, and the thread shows no message. */
	hidden?: boolean;
}

/** Younger than this, a message can't be older than the work it talks about. */
export const AGE_FROM_MS = 10 * 60_000;

const ago = (ms: number): string => {
	const min = Math.max(0, Math.floor(ms / 60_000));
	if (min < 60) return `${min} min ago`;
	const h = Math.floor(min / 60);
	return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
};

/** When a message that waited was written, on this computer's clock; empty for a young one. */
function age({
	since,
	edited,
}: NonNullable<OutgoingMessage["waited"]>): string {
	const now = Date.now();
	const at = new Date(since);
	const old = now - at.getTime();
	if (old < AGE_FROM_MS) return "";
	const two = (n: number) => String(n).padStart(2, "0");
	const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
	const day =
		at.toDateString() === new Date(now).toDateString()
			? ""
			: `on ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} `;
	const changed = edited
		? `, edited ${ago(now - new Date(edited).getTime())}`
		: "";
	return `. Written ${ago(old)}, ${day}at ${time}${changed}`;
}

/** A name on one line and without brackets, so it can't close the header or add a line to it. */
export const plain = (name: string) =>
	name.replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();

function senderOf(origin: MessageOrigin): string {
	const name = plain(origin.name ?? "");
	const link = origin.link ? ` (${plain(origin.link)})` : "";
	switch (origin.kind) {
		case "person":
			return "the user";
		case "child":
			return `${name || "a thread"}${link}, a thread you started`;
		case "thread":
			return `${name || "a thread"}${link}, another thread`;
		case "schedule":
			return name ? `the schedule "${name}"` : "a schedule";
		case "pr":
			return name
				? `a pull request update on ${name}`
				: "a pull request update";
		case "wake":
			return name || "a wake you scheduled";
		case "app":
			return `${name || "an app"}, an app the user connected to direct their threads`;
		case "system":
			return "PrismaLens";
	}
}

/** Who put a message before the others; the words after it are still its sender's. */
function cutIn(
	origin: MessageOrigin,
	by: MessageOrigin | undefined,
	edited: boolean,
): string {
	if (!by) return edited ? ". The user edited it" : "";
	if (by.kind === "person")
		return edited
			? ". The user edited it and sent it now"
			: ". The user sent it now";
	if (edited) return `. The user edited it${cutIn(origin, by, false)}`;
	return (by.id ? by.id === origin.id : by.kind === origin.kind)
		? ". It was sent now, ahead of others"
		: `. Sent now by ${senderOf(by)}`;
}

function headed(
	origin: MessageOrigin,
	text: string,
	{ nowBy, waited }: Pick<OutgoingMessage, "nowBy" | "waited"> = {},
	midTurn = false,
): string {
	const now =
		(origin.kind === "person" ? "" : cutIn(origin, nowBy, !!waited?.edited)) +
		(waited ? age(waited) : "") +
		(midTurn ? ". Sent while you work" : "");
	const header =
		origin.kind === "person"
			? `[From ${senderOf(origin)}${now}]`
			: origin.kind === "app"
				? `[From ${senderOf(origin)}. It can't approve anything for the user${now}]`
				: `[From ${senderOf(origin)}, not the user${now}]`;
	return `${header}\n${text}`;
}

/** `text` with every line marked as quoted, so none of them reads as a heading. */
export const quoted = (text: string) =>
	`> ${text.replace(/\r\n?|\n/g, "\n> ")}`;

/** Another sender's message as a note holds it: who sent it, as the live prompt says it, then its words, quoted. */
export const sentWords = (origin: MessageOrigin, text: string) =>
	headed(origin, quoted(text));

/** A file's mark in a prompt's text: it takes no place in the parts the text was joined from. */
const MARK = /^\ue001[0-9a-f-]{36}\ue002/i;

/**
 * Each part's slice of `text`, which joins the parts with blank lines and may hold marks for its
 * files; a mark at a part's end stays with that part. Empty when `text` was not joined from them.
 */
function markedParts(text: string, parts: readonly MessagePart[]): string[] {
	const out: string[] = [];
	let at = 0;
	for (const [i, p] of parts.entries()) {
		let slice = "";
		for (let left = p.text.length; ; ) {
			const mark = MARK.exec(text.slice(at))?.[0];
			if (mark) {
				slice += mark;
				at += mark.length;
			} else if (left-- > 0 && at < text.length) slice += text[at++];
			else break;
		}
		if (slice.replace(new RegExp(MARK.source.slice(1), "gi"), "") !== p.text)
			return [];
		out.push(slice);
		if (i < parts.length - 1) {
			if (!text.startsWith("\n\n", at)) return [];
			at += 2;
		}
	}
	return at === text.length ? out : [];
}

/** A message as a queue, a job or an event holds it; `origin` is absent on one from before #1334 L12. */
export type Said = Pick<
	OutgoingMessage,
	"text" | "parts" | "asSent" | "nowBy" | "waited"
> & {
	origin?: MessageOrigin;
};

/**
 * The slash command a message is, or null. Another thread's or an app's message never is one:
 * it would run in this session without the line that says who sent it.
 */
export function commandOf(said: Said): string | null {
	const kind = said.origin?.kind;
	return kind === "thread" ||
		kind === "child" ||
		kind === "app" ||
		(said.parts?.length ?? 0) > 1
		? null
		: commandLine(said.text);
}

/**
 * `text` as the agent reads it: one line first says what sent it and that it isn't the user.
 * A person's message goes as it is, unless it waited long, and so does a slash command. `text` is the message `said`
 * holds, with any marks for its files.
 */
export function withSender(text: string, said: Said, midTurn = false): string {
	if (said.asSent || commandOf(said)) return text;
	const { origin, parts, waited } = said;
	// A part among others names its sender even when that is the user, or it would read as the part before it.
	if (parts?.some((p) => p.origin.kind !== "person")) {
		const marked = markedParts(text, parts);
		return parts
			.map((p, i) => headed(p.origin, marked[i] ?? p.text, said, midTurn))
			.join("\n\n");
	}
	// Agents present any message in a running turn as the user's own, so this line always names the sender.
	if (midTurn) return headed(origin ?? { kind: "person" }, text, said, true);
	if (!origin || (parts?.length && origin.kind !== "person")) return text;
	if (origin.kind === "person" && !(waited && age(waited))) return text;
	return headed(origin, text, said);
}
