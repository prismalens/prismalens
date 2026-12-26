// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The thread list's model (#1101 category 1): pinned threads, every other thread flat with
 * what needs you first, and Settled at the foot. Threads an agent started are ordinary rows.
 * Pure, so the order has tests.
 */
import type {
	ThreadRow,
	ThreadStatusInfo,
	ThreadUnit,
} from "@prismalens/contracts";
import { isAskStatus, needsYouNow, statusOf } from "@/lib/thread-status";

export interface ListNode {
	id: string;
	thread: ThreadRow;
	info: ThreadStatusInfo;
	/** Last activity, ms. */
	at: number;
	/** The unit the node came from: an incident's chip, its section. */
	unit: ThreadUnit;
}

export interface ThreadListModel {
	/** The rows below that need you, asks first, in the order the list draws them. */
	needs: ListNode[];
	/** Every thread needing you, even beyond what loaded. */
	needsCount: number;
	/** Of those, the ones waiting on an answer, beyond what loaded too. */
	asksCount: number;
	pinned: ListNode[];
	active: ListNode[];
	settled: ListNode[];
	settledCount: number;
}

const time = (at: string | null | undefined) => (at ? Date.parse(at) : 0);

/** This device's view of a row's status over the server's, e.g. an ask it just answered. */
export type StatusAdjust = (
	t: ThreadRow,
	info: ThreadStatusInfo,
) => ThreadStatusInfo;

/** Every thread of a unit as its own row; an incident's threads are siblings too. */
export function nodesOf(
	unit: ThreadUnit,
	adjust: StatusAdjust = (_t, info) => info,
): ListNode[] {
	return unit.threads.map((t) => ({
		id: t.id,
		thread: t,
		info: adjust(t, statusOf(t)),
		at: time(t.lastActivityAt),
		unit,
	}));
}

/** Newest first, with what needs you above the rest and an ask above a failure. */
export const byNeed = (a: ListNode, b: ListNode) =>
	need(b) - need(a) || b.at - a.at;
const need = (n: ListNode) =>
	isAskStatus(n.info.status) ? 2 : needsYouNow(n.thread, n.info) ? 1 : 0;

/** A pin holds its place: only the person moves it. */
export const byPin = (a: ListNode, b: ListNode) =>
	time(a.thread.pinnedAt) - time(b.thread.pinnedAt);

/** The number a badge can hold; the list has the exact one. */
export const capped = (n: number) => (n > 9 ? "9+" : String(n));

/** "2 to answer, 1 needs a look": what the one number is made of. */
export function needsWords(
	m: Pick<ThreadListModel, "asksCount" | "needsCount">,
) {
	const answer = m.asksCount;
	const look = Math.max(m.needsCount - answer, 0);
	return [
		answer && `${answer} to answer`,
		look && `${look} ${look === 1 ? "needs" : "need"} a look`,
	]
		.filter(Boolean)
		.join(", ");
}

/** The list's sections from feed units; each count is the server's, past what loaded, when it sent one. */
export function threadList(
	units: readonly ThreadUnit[],
	needsCount?: number,
	settledCount?: number,
	adjust?: StatusAdjust,
	asksCount?: number,
): ThreadListModel {
	let needsDelta = 0;
	let asksDelta = 0;
	let settledMoves = 0;
	const pinned: ListNode[] = [];
	const active: ListNode[] = [];
	const settled: ListNode[] = [];
	for (const unit of units) {
		const nodes = nodesOf(unit, adjust);
		const wasSettled = unit.section === "settled";
		if (wasSettled && nodes.every((n) => isAskStatus(n.info.status)))
			settledMoves++;
		for (const n of nodes) {
			if (adjust) {
				needsDelta +=
					Number(needsYouNow(n.thread, n.info)) - Number(needsYouNow(n.thread));
				asksDelta +=
					Number(isAskStatus(n.info.status)) -
					Number(isAskStatus(statusOf(n.thread).status));
			}
			if (wasSettled && !isAskStatus(n.info.status)) settled.push(n);
			else if (n.thread.pinnedAt) pinned.push(n);
			else active.push(n);
		}
	}
	pinned.sort(byPin);
	active.sort(byNeed);
	settled.sort((a, b) => b.at - a.at);
	const needs = [...pinned, ...active]
		.filter((n) => need(n) > 0)
		.sort((a, b) => need(b) - need(a));
	return {
		needs,
		needsCount: Math.max((needsCount ?? 0) + needsDelta, needs.length),
		asksCount: Math.max(
			(asksCount ?? 0) + asksDelta,
			needs.filter((n) => need(n) === 2).length,
		),
		pinned,
		active,
		settled,
		settledCount: Math.max((settledCount ?? 0) - settledMoves, settled.length),
	};
}
