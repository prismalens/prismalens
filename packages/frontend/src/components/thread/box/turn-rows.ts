// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSummary } from "@prismalens/contracts";
import { useRef } from "react";
import { liveSubagents } from "./box-readings";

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

/**
 * Which sub-agents the box draws one by one, by session id. A drawn one keeps its line as its
 * state changes; with no line free, a newcomer takes a finished one's, and a failed one a
 * running one's.
 */
export function seatSubagents(
	before: readonly string[],
	subagents: readonly SubagentSummary[],
	room: number,
): string[] {
	const state = new Map(subagents.map((s) => [s.sessionId, s.state]));
	const seats = before.filter((id) => state.has(id)).slice(0, room);
	for (const s of liveSubagents(subagents)) {
		if (seats.includes(s.sessionId)) continue;
		if (seats.length < room) {
			seats.push(s.sessionId);
			continue;
		}
		const over = (states: SubagentSummary["state"][]) =>
			seats.findIndex((id) => {
				const now = state.get(id);
				return !!now && states.includes(now);
			});
		const ended = over(["completed", "cancelled"]);
		const at = ended < 0 && s.state === "failed" ? over(["running"]) : ended;
		if (at >= 0) seats[at] = s.sessionId;
	}
	return seats;
}

export function useSubagentSeats(
	subagents: readonly SubagentSummary[],
	total: number,
	most: number,
	turn: string,
): { shown: SubagentSummary[]; more: number } {
	const kept = useInTurn<{ seats: string[]; more: boolean }>(turn, () => ({
		seats: [],
		more: false,
	}));
	// The last line is the "N more" row's, once anything live has no line of its own.
	const seats = seatSubagents(kept.value.seats, subagents, most - 1);
	const waiting = liveSubagents(subagents).some(
		(s) => !seats.includes(s.sessionId),
	);
	kept.value = { seats, more: kept.value.more || waiting };
	return {
		shown: seats.flatMap(
			(id) => subagents.find((s) => s.sessionId === id) ?? [],
		),
		more: kept.value.more
			? Math.max(total, subagents.length) - seats.length
			: 0,
	};
}
