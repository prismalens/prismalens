// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type InvestigationJobData,
	type MessageOrigin,
	type MessagePart,
	partsOf,
} from "@prismalens/contracts";
import type { OutgoingMessage } from "@prismalens/engine";
import { CONTINUE_TEXT } from "./restart-recovery.js";

/** A job for a new thread: its opening message names its sender, so a forgotten one does not compile. */
export type OpeningJob = InvestigationJobData & { origin: MessageOrigin };
type Resume = NonNullable<InvestigationJobData["resume"]>;

export const fromPerson = (text: string): OutgoingMessage => ({
	text,
	origin: { kind: "person" },
});
export const fromSystem = (text: string): OutgoingMessage => ({
	text,
	origin: { kind: "system" },
});

/** A follow-up job's message. One queued before #1334 L12 is read through its envelope, which is cut. */
export function jobMessage(resume: Resume): OutgoingMessage {
	if (resume.origin)
		return {
			text: resume.text,
			origin: resume.origin,
			...(resume.parts?.length ? { parts: resume.parts } : {}),
			...(resume.asSent ? { asSent: true } : {}),
		};
	if (resume.text === CONTINUE_TEXT) return fromSystem(resume.text);
	const [part] = partsOf({
		text: resume.text,
		...(resume.cause ? { via: { cause: resume.cause } } : {}),
	}) as [MessagePart];
	// A wake's message is never a person's, whatever its text.
	return part.origin.kind === "person" && resume.wakeId
		? fromSystem(resume.text)
		: part;
}

/** Who sent a job's opening message, for a job queued before it said so too. */
export function openingOrigin(data: InvestigationJobData): MessageOrigin {
	if (data.origin) return data.origin;
	if (data.thread?.byAgent && data.startedBy !== "person")
		return { kind: "thread" };
	if (data.startedBy === "schedule" || data.scheduled)
		return { kind: "schedule" };
	return data.unattended ? { kind: "system" } : { kind: "person" };
}

/** The connected app whose message a job carries or continues, or null. */
export function appOf(data: InvestigationJobData): string | null {
	const said = data.resume
		? jobMessage(data.resume)
		: { origin: openingOrigin(data) };
	const origins = [
		said.origin,
		...("parts" in said ? (said.parts ?? []) : []).map((p) => p.origin),
	];
	return origins.find((o) => o.kind === "app")?.id ?? data.app ?? null;
}

/** The person pressed Resume or Retry now: the turn is theirs, whoever's message it goes on with. */
export const pressedByPerson = (resume: Resume | undefined): boolean =>
	resume?.restart?.by === "operator" || resume?.cause === "retry";

/** Messages as one, a blank line between them, each with its own sender; `mixed` is who a batch of several kinds is from. */
export function batchOf(
	parts: readonly MessagePart[],
	mixed: "person" | "system",
): OutgoingMessage {
	const [first] = parts;
	const text = parts.map((p) => p.text).join("\n\n");
	if (parts.length === 1 && first) return { text, origin: first.origin };
	const kinds = new Set(parts.map((p) => p.origin.kind));
	if (kinds.size === 1 && first) {
		const { kind } = first.origin;
		return kind === "person"
			? { text, origin: { kind } }
			: { text, origin: { kind }, parts: [...parts] };
	}
	return { text, origin: { kind: mixed }, parts: [...parts] };
}

const LABEL_CHARS = 120;
const firstLine = (text: string): string => {
	const line =
		text
			.replace(/^\[PrismaLens\] /, "")
			.trim()
			.split("\n")[0] ?? "";
	return line.length > LABEL_CHARS
		? `${line.slice(0, LABEL_CHARS - 1)}…`
		: line;
};

/** What a waiting row says for a message that no person, thread or app wrote; theirs show their own words. */
export function labelOf({
	text,
	origin,
	parts = [],
}: OutgoingMessage): string | undefined {
	switch (origin.kind) {
		case "schedule":
			return "scheduled message";
		case "pr":
			return "new activity";
		case "wake":
			return firstLine(text) || undefined;
		case "system":
			if (origin.about) return `your answer about ${origin.about}`;
			if (
				parts.length > 1 &&
				parts.every((p) => ["thread", "child"].includes(p.origin.kind))
			)
				return `results from ${parts.length} threads`;
			return firstLine(text) || undefined;
		default:
			return undefined;
	}
}

/** The fields a job's `resume`, a queued line or an event keeps of who sent a message. */
export const senderOf = (said: OutgoingMessage) => ({
	origin: said.origin,
	...(said.parts?.length ? { parts: said.parts } : {}),
	...(said.asSent ? { asSent: true } : {}),
});
