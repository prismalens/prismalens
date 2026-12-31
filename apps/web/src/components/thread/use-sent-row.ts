// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { useLayoutEffect, useRef, useState } from "react";
import type { PendingMessage } from "@/lib/thread-events";

/** A message sent from this page, and the transcript row that shows it now. */
export interface SentRow {
	id: string;
	row: string;
}

/**
 * The last message sent here to a resting agent: the view is moved to it. A send that
 * waits its turn, and a refused send leaving the line, move nothing.
 */
export function useSentRow(
	pending: readonly PendingMessage[],
	active: boolean,
	events: readonly CanonicalEvent[],
): SentRow | null {
	const [sent, setSent] = useState<string | null>(null);
	const known = useRef<Set<string>>(null);
	known.current ??= new Set(pending.map((p) => p.id));
	useLayoutEffect(() => {
		const added = pending.filter((p) => !known.current?.has(p.id));
		for (const p of added) known.current?.add(p.id);
		const newest = added.at(-1);
		if (newest && !active) setSent(newest.id);
	}, [pending, active]);
	const message = pending.find((p) => p.id === sent);
	if (!message) return null;
	const recorded = message.messageId
		? events.findLast(
				(e) =>
					e.kind === "operator_message" && e.messageId === message.messageId,
			)
		: undefined;
	return {
		id: message.id,
		row: recorded
			? `${recorded.branchId}-${recorded.seq}`
			: `pending-${message.id}`,
	};
}
