// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The thread list's model (#1101 category 1): Needs you on top with its full count,
 * pinned threads, every other thread flat, and Settled at the foot. Threads an agent
 * started are ordinary rows; those that need nothing sink below the rest. Pure, so
 * the order has tests.
 */
import {
	isNeedsYou,
	type ThreadRow,
	type ThreadStatusInfo,
	type ThreadUnit,
} from "@prismalens/contracts";
import { statusUrgency } from "@/components/kit/Status";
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
	needs: ListNode[];
	/** Every thread needing you, even beyond what loaded. */
	needsCount: number;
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

/** An agent started it; a person's fork is not. */
export const agentStarted = (n: ListNode) =>
	n.thread.startedBy?.via === "agent";

/** A starter's agent-started threads at any depth, by bucket, from the rows loaded. */
export interface FamilyCounts {
	needs: number;
	working: number;
	failed: number;
	done: number;
}

/** Each loaded starter's family counts; a fork or side question is not family. */
export function familyCounts(
	nodes: readonly ListNode[],
): Map<string, FamilyCounts> {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const out = new Map<string, FamilyCounts>();
	for (const n of nodes) {
		const s = n.info.status;
		const bucket: keyof FamilyCounts = isNeedsYou(s)
			? "needs"
			: s === "failed"
				? "failed"
				: s === "working"
					? "working"
					: "done";
		const seen = new Set([n.id]);
		for (let up = n; agentStarted(up); ) {
			const id = up.thread.startedBy?.id;
			if (!id || seen.has(id)) break;
			seen.add(id);
			const c = out.get(id) ?? { needs: 0, working: 0, failed: 0, done: 0 };
			c[bucket]++;
			out.set(id, c);
			const parent = byId.get(id);
			if (!parent) break;
			up = parent;
		}
	}
	return out;
}

/** The loaded top starter of an agent-started row, or null when it has none in `byId`. */
export function topStarter(
	n: ListNode,
	byId: ReadonlyMap<string, ListNode>,
): ListNode | null {
	let top: ListNode | null = null;
	const seen = new Set([n.id]);
	for (let up = n; agentStarted(up); ) {
		const parent = byId.get(up.thread.startedBy?.id ?? "");
		if (!parent || seen.has(parent.id)) break;
		seen.add(parent.id);
		top = parent;
		up = parent;
	}
	return top;
}

/** One indent level: each row whose top starter is listed follows it, in list order. */
export function nestUnder(
	nodes: readonly ListNode[],
): { node: ListNode; nested: boolean }[] {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const under = new Map<string, ListNode[]>();
	const tops: ListNode[] = [];
	for (const n of nodes) {
		const top = topStarter(n, byId);
		if (top) under.set(top.id, [...(under.get(top.id) ?? []), n]);
		else tops.push(n);
	}
	return tops.flatMap((t) => [
		{ node: t, nested: false },
		...(under.get(t.id) ?? []).map((node) => ({ node, nested: true })),
	]);
}

/** Rows that need nothing recede once seen. */
export function recedes(n: ListNode): boolean {
	return !n.thread.unseen && quiet(n);
}

/**
 * An agent-started row that needs nothing sinks below the rest (#1101 cat 1 item 1), unread
 * or not: its starter reads it, so a person's own threads stay on top.
 */
const sinks = (n: ListNode) => agentStarted(n) && quiet(n);

function quiet({ info }: ListNode) {
	return (
		info.status === "done" ||
		info.status === "stopped" ||
		info.status === "waiting"
	);
}

const byRecency = (a: ListNode, b: ListNode) =>
	Number(sinks(a)) - Number(sinks(b)) || b.at - a.at;

/**
 * Needs you by the status registry's urgency (asks, then Blocked and Failed, then
 * Limited), then the longest wait first. Home and the sidebar read this one order.
 */
export const byUrgency = (a: ListNode, b: ListNode) =>
	statusUrgency(a.info.status) - statusUrgency(b.info.status) || a.at - b.at;

/**
 * Who started the rows the list keeps (#1101 cat 1). Threads never nest: they are flat
 * siblings (#1101 decision, 2026-11-13), so many agent-started rows are hidden, not folded.
 */
export type StartedByFilter = "people" | "agents";

export const STARTED_BY_FILTERS: Readonly<
	Record<StartedByFilter, { label: string; keep: (n: ListNode) => boolean }>
> = {
	people: { label: "People", keep: (n) => !agentStarted(n) },
	agents: { label: "Agents", keep: agentStarted },
};

/** The list's sections from feed units; `needsCount` is the server's full count when it sent one. */
export function threadList(
	units: readonly ThreadUnit[],
	needsCount?: number,
	settledCount?: number,
	adjust?: StatusAdjust,
): ThreadListModel {
	const needs: ListNode[] = [];
	let needsDelta = 0;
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
			const needsNow = needsYouNow(n.thread, n.info);
			if (adjust)
				needsDelta += Number(needsNow) - Number(needsYouNow(n.thread));
			if (wasSettled && !isAskStatus(n.info.status)) settled.push(n);
			else if (needsNow) needs.push(n);
			else if (n.thread.pinnedAt) pinned.push(n);
			else active.push(n);
		}
	}
	needs.sort(byUrgency);
	pinned.sort((a, b) => b.at - a.at);
	active.sort(byRecency);
	settled.sort((a, b) => b.at - a.at);
	return {
		needs,
		needsCount: Math.max((needsCount ?? 0) + needsDelta, needs.length),
		pinned,
		active,
		settled,
		settledCount: Math.max((settledCount ?? 0) - settledMoves, settled.length),
	};
}
