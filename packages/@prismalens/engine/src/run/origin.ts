// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageOrigin, MessagePart } from "@prismalens/contracts";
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
			return "a wake you scheduled";
		case "app":
			return `${name || "an app"}, an app the user connected to direct their threads`;
		case "system":
			return "PrismaLens";
	}
}

/** Who put a message before the others; the words after it are still its sender's. */
function cutIn(origin: MessageOrigin, by: MessageOrigin | undefined): string {
	if (!by) return "";
	if (by.kind === "person") return ". The user sent it now";
	return (by.id ? by.id === origin.id : by.kind === origin.kind)
		? ". It was sent now, ahead of others"
		: `. Sent now by ${senderOf(by)}`;
}

function headed(
	origin: MessageOrigin,
	text: string,
	nowBy?: MessageOrigin,
): string {
	const now = cutIn(origin, nowBy);
	const header =
		origin.kind === "person"
			? `[From ${senderOf(origin)}]`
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
	"text" | "parts" | "asSent" | "nowBy"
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
 * A person's message and a slash command go as they are. `text` is the message `said`
 * holds, with any marks for its files.
 */
export function withSender(text: string, said: Said): string {
	if (said.asSent || commandOf(said)) return text;
	const { origin, parts, nowBy } = said;
	// A part among others names its sender even when that is the user, or it would read as the part before it.
	if (parts?.some((p) => p.origin.kind !== "person")) {
		const marked = markedParts(text, parts);
		return parts
			.map((p, i) => headed(p.origin, marked[i] ?? p.text, nowBy))
			.join("\n\n");
	}
	if (parts?.length || !origin || origin.kind === "person") return text;
	return headed(origin, text, nowBy);
}
