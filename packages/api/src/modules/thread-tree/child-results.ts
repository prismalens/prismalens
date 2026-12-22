// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { THREAD_MESSAGE_CHARS } from "@prismalens/contracts";
import type { OutgoingMessage } from "@prismalens/engine";

/** The stored type of a finished thread's result, written by PrismaLens for the thread that started it. */
export const RESULT = "result";

/** Starts below a person's thread: deeper ones are refused. */
export const MAX_DEPTH = 3;

/** One result per end: a later turn of the same thread ends at another time. */
export const resultKey = (endedAt: Date) => `result:${endedAt.toISOString()}`;

/** The thread's closing message, cut to fit, and where the rest is. */
export function resultText(answer: string | null, link: string): string {
	const more = `Read the whole thread with pl_thread_read: ${link}`;
	const room = THREAD_MESSAGE_CHARS - more.length - 2;
	const said = answer?.trim() || "It finished without a closing message.";
	return `${said.length > room ? `${said.slice(0, room - 1)}…` : said}\n\n${more}`;
}

/** Several finished threads as the one message their starter reads, each part under its sender's line. */
export function resultsMessage(
	results: readonly OutgoingMessage[],
): OutgoingMessage {
	const [only] = results;
	if (only && results.length === 1) return only;
	return {
		text: results.map((r) => r.text).join("\n\n"),
		origin: { kind: "system" },
		parts: results.map((r) => ({ origin: r.origin, text: r.text })),
	};
}
