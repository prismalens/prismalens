// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WaitingMessage } from "@/lib/investigation-events";

/** A message that left the line keeps its place this long for the conversation to have it. */
const CROSS_MS = 10_000;

interface Crossing {
	message: WaitingMessage;
	until: number;
}

/**
 * The waiting line and the conversation reach the page on two paths. A message on its way from one
 * to the other is shown exactly once: here until the conversation has it, and not here after that,
 * also while an older read of the line still lists it.
 */
export function useLineCrossing({
	queued,
	lineAt,
	done,
	given,
}: {
	queued: readonly WaitingMessage[];
	/** When `queued` was read. */
	lineAt: number;
	/** The ids the conversation has, and the removed ones. */
	done: ReadonlySet<string>;
	/** The ids shown as given to the agent, or as maybe unread. */
	given: ReadonlySet<string>;
}): { rows: readonly WaitingMessage[]; crossing: ReadonlySet<string> } {
	const seenAt = useRef(new Map<string, number>());
	for (const id of done)
		if (!seenAt.current.has(id)) seenAt.current.set(id, Date.now());
	const waiting = queued.filter(
		(m) => !m.messageId || (seenAt.current.get(m.messageId) ?? 0) <= lineAt,
	);
	const last = useRef<readonly WaitingMessage[]>([]);
	const [crossings, setCrossings] = useState<readonly Crossing[]>([]);
	const has = (id: string | undefined) =>
		!id ||
		done.has(id) ||
		given.has(id) ||
		queued.some((m) => m.messageId === id);
	// Before paint: the message is never missing for a frame.
	useLayoutEffect(() => {
		const left = last.current.filter((m) => !has(m.messageId));
		last.current = queued;
		setCrossings((was) => {
			const kept = was.filter((c) => !has(c.message.messageId));
			if (!left.length && kept.length === was.length) return was;
			const until = Date.now() + CROSS_MS;
			return [...kept, ...left.map((message) => ({ message, until }))];
		});
	});
	const due = crossings.length
		? Math.min(...crossings.map((c) => c.until))
		: null;
	useEffect(() => {
		if (due === null) return;
		const t = window.setTimeout(
			() => setCrossings((was) => was.filter((c) => c.until > Date.now())),
			Math.max(0, due - Date.now()) + 1,
		);
		return () => window.clearTimeout(t);
	}, [due]);
	const shown = crossings.filter((c) => !has(c.message.messageId));
	return {
		rows: [...shown.map((c) => c.message), ...waiting],
		crossing: new Set(shown.map((c) => c.message.messageId ?? "")),
	};
}
