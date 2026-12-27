// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useState } from "react";
import { coarsePointer } from "@/lib/coarse-pointer";

/** Which waiting messages stand open, and whether the rest are folded into a line. */
export interface Shown {
	on: readonly string[];
	folded: boolean;
}

/**
 * What is open stays open and what is folded stays folded until nothing open is left, so a folded
 * message never slides in under the pointer. `kept` is open wherever it stands.
 */
export function nextShown(
	was: Shown,
	live: readonly string[],
	room: number,
	kept: readonly string[] = [],
): Shown {
	const on = new Set(live.filter((k) => was.on.includes(k)));
	if (!on.size || !was.folded)
		for (const k of live) {
			if (on.size >= room) break;
			on.add(k);
		}
	for (const k of kept) if (live.includes(k)) on.add(k);
	return { on: live.filter((k) => on.has(k)), folded: on.size < live.length };
}

const same = (a: Shown, b: Shown) =>
	a.folded === b.folded && a.on.join("\n") === b.on.join("\n");

export function useShownMessages(
	live: readonly string[],
	room: number,
	kept: readonly string[],
): ReadonlySet<string> {
	const [was, setWas] = useState<Shown & { room: number }>({
		on: [],
		folded: false,
		room,
	});
	const from = was.room === room ? was : { on: [], folded: false };
	const next = nextShown(from, live, room, kept);
	if (was.room !== room || !same(was, next)) setWas({ ...next, room });
	return new Set(next.on);
}

/** A phone's keyboard, or a phone on its side, leaves this little of the page. */
const SHORT_PX = 480;

/** Whether a touch screen shows too little of the page for more than one waiting message. */
export function useShortView(): boolean {
	const [short, setShort] = useState(false);
	useEffect(() => {
		const view = window.visualViewport;
		if (!view || !coarsePointer()) return;
		const read = () => setShort(view.height < SHORT_PX);
		read();
		view.addEventListener("resize", read);
		return () => view.removeEventListener("resize", read);
	}, []);
	return short;
}
