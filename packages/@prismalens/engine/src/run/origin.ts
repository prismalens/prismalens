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
}

/** A name on one line and without brackets, so it can't close the header or add a line to it. */
const plain = (name: string) =>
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
		case "system":
			return "PrismaLens";
	}
}

function headed(origin: MessageOrigin, text: string): string {
	const header =
		origin.kind === "person"
			? `[From ${senderOf(origin)}]`
			: `[From ${senderOf(origin)}, not the user]`;
	return `${header}\n${text}`;
}

/** A message as a queue, a job or an event holds it; `origin` is absent on one from before #1334 L12. */
export type Said = Pick<OutgoingMessage, "text" | "parts" | "asSent"> & {
	origin?: MessageOrigin;
};

/**
 * The slash command a message is, or null. Another thread's message never is one: it would
 * run in this session without the line that says who sent it.
 */
export function commandOf(said: Said): string | null {
	const kind = said.origin?.kind;
	return kind === "thread" || kind === "child" || (said.parts?.length ?? 0) > 1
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
	const { origin, parts } = said;
	// A part among others names its sender even when that is the user, or it would read as the part before it.
	if (parts?.some((p) => p.origin.kind !== "person"))
		return parts.map((p) => headed(p.origin, p.text)).join("\n\n");
	if (parts?.length || !origin || origin.kind === "person") return text;
	return headed(origin, text);
}
