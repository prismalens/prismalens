// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { startTransition, useEffect, useState } from "react";
import { relTime } from "@/components/kit/rel-time";

/**
 * The current time, ticking. Null on the first render, so anything derived from "now" (an age,
 * a countdown) is drawn without it; it fills in once the component has mounted.
 */
export function useNow(intervalMs = 10_000): number | null {
	const [now, setNow] = useState<number | null>(null);
	useEffect(() => {
		setNow(Date.now());
		// A tick redraws every age at once: as a transition React draws it in slices, never one long task (#1101 bar 1.8).
		const id = window.setInterval(
			() => startTransition(() => setNow(Date.now())),
			intervalMs,
		);
		return () => window.clearInterval(id);
	}, [intervalMs]);
	return now;
}

/** An age in the kit's one relative format ("4m", "3h"); empty until `now` is known. */
export function ago(at: string | Date | number, now: number | null): string {
	return relTime(at, now);
}
