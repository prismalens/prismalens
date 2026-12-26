// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { useSyncExternalStore } from "react";
import {
	byNeed,
	byPin,
	type ListNode,
	nodesOf,
	type ThreadListModel,
} from "@/lib/thread-list";

/**
 * The open thread's row as it last stood outside Settled. Its page writes it, not the list: a phone's
 * list is not mounted while the thread is settled. A reload forgets it.
 */
let open: ThreadRow | null = null;
let settled = false;
let shown: ThreadRow | null = null;
const listeners = new Set<() => void>();

function publish() {
	const next = settled ? open : null;
	if (next === shown) return;
	shown = next;
	for (const l of listeners) l();
}

export const openRow = {
	/** The page's thread, unsettled: its row as the list draws it now. */
	stands: (row: ThreadRow) => {
		open = row;
		settled = false;
		publish();
	},
	/** The page's thread is settled; one that opened so keeps its place in Settled. A pin changed since moves it. */
	settled: (id: string, now?: ThreadRow) => {
		settled = open?.id === id;
		if (
			open &&
			settled &&
			now &&
			(now.pinnedAt ?? null) !== (open.pinnedAt ?? null)
		)
			open = { ...open, pinnedAt: now.pinnedAt };
		publish();
	},
	/** The person left the thread. */
	left: (id: string) => {
		if (open?.id !== id) return;
		open = null;
		settled = false;
		publish();
	},
};

const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => void listeners.delete(l);
};
const read = () => shown;

/** The row to keep in place though its thread is settled, while its page is open. */
export const useKeptRow = () => useSyncExternalStore(subscribe, read, read);

/** The list with that row where it stood, sorted as if it were not settled. Every count stays the server's. */
export function withKeptRow(
	model: ThreadListModel,
	kept: ThreadRow | null,
): ThreadListModel {
	const [was] = kept ? nodesOf({ section: kept.section, threads: [kept] }) : [];
	if (!was || [...model.pinned, ...model.active].some((n) => n.id === was.id))
		return model;
	const now = model.settled.find((n) => n.id === was.id);
	const drawn: ListNode = {
		...was,
		...now,
		thread: {
			...was.thread,
			...now?.thread,
			section: "settled",
			pinnedAt: was.thread.pinnedAt,
		},
	};
	const [section, order] = was.thread.pinnedAt
		? (["pinned", byPin] as const)
		: (["active", byNeed] as const);
	return {
		...model,
		settled: model.settled.filter((n) => n.id !== was.id),
		[section]: [...model[section], was]
			.sort(order)
			.map((n) => (n === was ? drawn : n)),
	};
}
