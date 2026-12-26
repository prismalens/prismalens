// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { WaitingMessage } from "./investigation-events";
import { isMac } from "./shortcuts";

/**
 * What sending now meets. `held`: a stop or failure holds the line. `limit`: the agent is at its
 * usage limit. `free`: nothing runs, but a message waits.
 */
export type LineMoment = "working" | "asking" | "held" | "limit" | "free";

export const nowKey = (): string => (isMac() ? "Cmd" : "Ctrl");

export interface LineWords {
	note: string;
	nowLabel: string;
}

/** What Enter and Send now do, for Send's hint, and Send now's name on a menu or a hint. */
export function sendWords(
	moment: LineMoment,
	agent: string,
	/** What the turn does with it, when that turn takes messages while it works. */
	effect: "joins" | "waits" | "stops" = "stops",
): LineWords {
	const say = (now: string) =>
		`Enter adds to the queue. ${nowKey()}+Enter ${now}`;
	switch (moment) {
		case "working":
			if (effect === "joins")
				return {
					note: say("steers: the agent reads it while it works"),
					nowLabel: "Steer: the agent reads it while it works",
				};
			if (effect === "waits")
				return {
					note: say("puts it first, after this turn"),
					nowLabel: "Send first, after this turn",
				};
			return {
				note: say("stops the current work, then sends"),
				nowLabel: "Stops the current work, then sends",
			};
		case "asking":
			return {
				note: say("puts it first, after your answer"),
				nowLabel: "Send first, after your answer",
			};
		case "held":
			return {
				note: say("sends only this one now"),
				nowLabel: "Send only this one now",
			};
		case "limit":
			return {
				note: say(`tries ${agent} now`),
				nowLabel: `Send now, tries ${agent} again`,
			};
		case "free":
			return { note: say("sends now"), nowLabel: "Send now" };
	}
}

/** The waiting messages, for a reader further up. */
export const waitsWords = (n: number, held: boolean): string => {
	const words = n === 1 ? "1 message waits" : `${n} messages wait`;
	return held ? `Stopped, ${words}` : words;
};

const MIN = 60_000;

/** How long a message has waited, from one minute on: "4 min", "3 h", "2 d". */
export function waitedFor(at: string, now: number | null): string | null {
	const min = now === null ? 0 : Math.floor((now - Date.parse(at)) / MIN);
	if (min < 1) return null;
	if (min < 60) return `${min} min`;
	const h = Math.floor(min / 60);
	return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** The messages past the first rows: how many, and from whom when not all are yours. */
export function moreWords(hidden: readonly WaitingMessage[]): string {
	const yours = hidden.filter((m) => !m.from).length;
	const others = new Set(hidden.flatMap((m) => (m.from ? [m.from] : [])));
	const files = hidden.reduce((n, m) => n + m.attachments.length, 0);
	const says = [
		...(yours && others.size ? [`${yours} from you`] : []),
		...others,
		...(files ? [files === 1 ? "1 file" : `${files} files`] : []),
	].join(", ");
	return `${hidden.length} more${says && `: ${says}`}`;
}

/** A sender's name in a row: at most a third of it, so the message's own words keep the rest. */
export const SENDER = "max-w-[33%] shrink-0";
