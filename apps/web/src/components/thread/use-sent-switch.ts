// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/wire/config/harness";
import { useEffect, useRef, useState } from "react";

const READ_MS = 2_000;
/** A switch that never took: the box goes back to what the thread's row says. */
const GIVE_UP_MS = 120_000;

export interface SentSwitch {
	harness: HarnessId;
	model?: string;
	effort?: string | null;
	speed?: string | null;
}

/**
 * The agent a send just switched the thread to. The thread's row names it only once the new
 * session opens, so the box shows the switch from here and reads the row until it agrees.
 */
export function useSentSwitch({
	harness,
	active,
	refresh,
}: {
	/** The thread's own agent, as last read. */
	harness: string | null | undefined;
	active: boolean;
	refresh: () => void;
}): [SentSwitch | null, (sent: SentSwitch) => void] {
	const [sent, setSent] = useState<SentSwitch | null>(null);
	const reread = useRef(refresh);
	reread.current = refresh;
	const wasActive = useRef(active);
	useEffect(() => {
		const ended = wasActive.current && !active;
		wasActive.current = active;
		if (ended || sent?.harness === harness) setSent(null);
	}, [active, harness, sent]);
	useEffect(() => {
		if (!sent) return;
		const read = setInterval(() => reread.current(), READ_MS);
		const giveUp = setTimeout(() => setSent(null), GIVE_UP_MS);
		return () => {
			clearInterval(read);
			clearTimeout(giveUp);
		};
	}, [sent]);
	return [sent, setSent];
}
