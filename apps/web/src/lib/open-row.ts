// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/wire";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { type AnyHost, perHost, useHost } from "@/lib/host/session";
import {
	byNeed,
	byPin,
	type ListNode,
	nodesOf,
	type ThreadListModel,
} from "@/lib/thread-list";

interface OpenRow {
	/** The open thread's row as it last stood outside Settled. */
	row: ThreadRow | null;
	settled: boolean;
}

/**
 * One per host, since two hosts may hold the same thread id. The thread's page writes it, not the
 * list: a phone's list is not mounted while the thread is settled. A reload forgets it.
 */
const openRows = perHost(() =>
	createStore<OpenRow>(() => ({ row: null, settled: false })),
);

export const openRow = {
	/** The page's thread, unsettled: its row as the list draws it now. */
	stands: (host: AnyHost, row: ThreadRow) =>
		openRows(host).setState({ row, settled: false }),
	/** The page's thread is settled; one that opened so keeps its place in Settled. A pin changed since moves it. */
	settled: (host: AnyHost, id: string, now?: ThreadRow) =>
		openRows(host).setState(({ row }) => {
			if (row?.id !== id) return { settled: false };
			const moved = now && (now.pinnedAt ?? null) !== (row.pinnedAt ?? null);
			return {
				settled: true,
				row: moved ? { ...row, pinnedAt: now.pinnedAt } : row,
			};
		}),
	/** The person left the thread. */
	left: (host: AnyHost, id: string) =>
		openRows(host).setState((was) =>
			was.row?.id === id ? { row: null, settled: false } : was,
		),
};

/** The row to keep in place though its thread is settled, while its page is open. */
export const useKeptRow = () =>
	useStore(openRows(useHost()), (s) => (s.settled ? s.row : null));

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
