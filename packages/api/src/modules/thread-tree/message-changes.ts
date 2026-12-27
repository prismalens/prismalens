// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";

export type MessageChangedEvent = Extract<
	CanonicalEvent,
	{ kind: "thread_message_changed" }
>;

/** Edited words quoted to the sender's agent, at most. */
const QUOTE_CHARS = 2_000;

/** A line per message the user changed, saying how it stands now; one removed and put back unchanged has none. */
export function changedLines(events: MessageChangedEvent[]): string[] {
	const byMessage = new Map<string, MessageChangedEvent[]>();
	for (const e of events)
		byMessage.set(e.messageId, [...(byMessage.get(e.messageId) ?? []), e]);
	return [...byMessage.values()].flatMap((all) => {
		const last = all.at(-1) as MessageChangedEvent;
		const to = `${last.peerTitle} (${last.peerLink})`;
		if (last.change === "removed")
			return [
				`The user removed your waiting message to ${to}: it won't be delivered.`,
			];
		const text = all.findLast((e) => e.change === "edited")?.text;
		if (text !== undefined) {
			const said =
				text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS)}…` : text;
			return [
				`The user edited your waiting message to ${to}. It now says:\n${said}`,
			];
		}
		// Removed before this prompt's events: the agent was told it was gone.
		return all[0]?.change === "restored"
			? [`The user put back your message to ${to}: it waits there again.`]
			: [];
	});
}
