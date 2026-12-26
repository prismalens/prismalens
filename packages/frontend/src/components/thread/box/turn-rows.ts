// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useRef } from "react";

/** Names the turn a thread is in or last had; it changes only when another begins. */
export function useTurn(threadId: string, live: boolean): string {
	const at = useRef({ threadId, live, n: 0 });
	const last = at.current;
	if (last.threadId !== threadId) at.current = { threadId, live, n: 0 };
	else if (last.live !== live)
		at.current = { threadId, live, n: last.n + (live ? 1 : 0) };
	return `${threadId}:${at.current.n}`;
}

/** A value kept from one draw to the next until another turn begins. */
function useInTurn<T>(turn: string, empty: () => T) {
	const kept = useRef<{ turn: string; value: T } | null>(null);
	if (kept.current?.turn !== turn) kept.current = { turn, value: empty() };
	return kept.current;
}

/** A fact as it is now, or as last seen in this turn once it is gone, so its row stays. */
export function useLastInTurn<T>(
	now: T | null,
	turn: string,
): { value: T; here: boolean } | null {
	const kept = useInTurn<T | null>(turn, () => null);
	if (now !== null) kept.value = now;
	return kept.value === null ? null : { value: kept.value, here: now !== null };
}

export interface KeptRow<T> {
	row: T;
	/** False once it ended; it keeps its place until another turn begins. */
	here: boolean;
}

export function keepRows<T extends { id: string }>(
	before: readonly KeptRow<T>[],
	now: readonly T[],
): KeptRow<T>[] {
	const seen = new Set(before.map((k) => k.row.id));
	return [
		...before.map((k) => {
			const row = now.find((r) => r.id === k.row.id);
			return row ? { row, here: true } : { row: k.row, here: false };
		}),
		...now.filter((r) => !seen.has(r.id)).map((row) => ({ row, here: true })),
	];
}

/** A list whose rows hold their places through a turn; `drop` lets go of one a person ended. */
export function useKeptRows<T extends { id: string }>(
	now: readonly T[],
	turn: string,
) {
	const kept = useInTurn<KeptRow<T>[]>(turn, () => []);
	const dropped = useInTurn<Set<string>>(turn, () => new Set());
	kept.value = keepRows(kept.value, now).filter(
		(k) => k.here || !dropped.value.has(k.row.id),
	);
	return {
		rows: kept.value,
		drop: (id: string) => {
			dropped.value.add(id);
		},
	};
}
