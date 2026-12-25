// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The thread list's rules (#1020): which section a thread sits in, and how
 * threads page as units. Pure, so the rules have tests.
 */
import {
	FAILURE_NEEDS_MS,
	isNeedsYou,
	isWorkflowLive,
	limitedResumesItself,
	type ThreadSection,
	type ThreadStatus,
} from "@prismalens/contracts";

const DAY_MS = 86_400_000;
const RANK: Record<ThreadSection, number> = {
	needs: 0,
	working: 1,
	active: 2,
	settled: 3,
};

export interface SectionFacts {
	status: string;
	awaitingApprovalAt: Date | null;
	lastTurnOutcome: string | null;
	lastVisitedAt: Date | null;
	settledAt: Date | null;
	lastActivityAt: Date;
	/** Its quiet days count from here when later than the activity. */
	reopenedAt?: Date | null;
	/** Off: a usage limit waits for the user, so a Limited thread needs them. */
	autoResume?: boolean | null;
	/** A usage limit's known reset; without one a Limited thread can't resume by itself. */
	limitResetsAt?: Date | null;
	/** `never`: quiet days alone never settle it (#1334 L2). */
	autoSettle?: string | null;
	/** It still owes work (a pending wake, cron fire, PR watch or open ask), so quiet days don't settle it. */
	holdsWork?: boolean;
}

/** An answer, a report or a failure landed after the operator last opened the thread. */
export function isUnseen(t: SectionFacts): boolean {
	if (isWorkflowLive(t.status)) return false;
	if (t.status !== "completed" && t.status !== "failed") return false;
	if (t.lastTurnOutcome === "stopped") return false;
	// Settling reads it too; held apart from lastVisitedAt so Undo restores the exact state.
	for (const seen of [t.lastVisitedAt, t.settledAt])
		if (seen && seen >= t.lastActivityAt) return false;
	return true;
}

const isAsk = (s?: ThreadStatus) => s === "approval" || s === "question";

/**
 * With its status (#1101 category 2), a thread needs you while it asks, is stopped, or
 * failed unseen or within a day; a live one that needs nothing is Working; a finished
 * thread is Done, not needs-you, even unseen.
 */
export function threadSection(
	t: SectionFacts,
	now: Date,
	settleAfterDays: number,
	status?: ThreadStatus,
): ThreadSection {
	const live = isWorkflowLive(t.status);
	// Settling answers a stop or a failure until something new happens; it never answers an ask.
	const putAway =
		!live && !!t.settledAt && t.settledAt >= t.lastActivityAt && !isAsk(status);
	if (status && !putAway) {
		const waitsOnItself =
			status === "limited" &&
			limitedResumesItself({
				autoResume: t.autoResume !== false,
				resetKnown: !!t.limitResetsAt,
			});
		if (
			isNeedsYou(status) &&
			!waitsOnItself &&
			(status !== "failed" ||
				isUnseen(t) ||
				now.getTime() - t.lastActivityAt.getTime() < FAILURE_NEEDS_MS)
		)
			return "needs";
	} else if (!status && ((live && t.awaitingApprovalAt) || isUnseen(t)))
		return "needs";
	if (live) return "working";
	// Settling holds only until new activity: anything later returns it to Active.
	if (t.settledAt && t.settledAt >= t.lastActivityAt) return "settled";
	// Unread work never settles by quiet days alone: it waits to be read (#1101 category 2).
	if (status && isUnseen(t)) return "active";
	return isQuiet(t, now, settleAfterDays) &&
		t.autoSettle !== "never" &&
		!t.holdsWork
		? "settled"
		: "active";
}

/** Past the quiet days with no settle: the only case `holdsWork` can change. */
export function isQuiet(
	t: Pick<SectionFacts, "lastActivityAt" | "reopenedAt">,
	now: Date,
	settleAfterDays: number,
): boolean {
	const since = Math.max(
		t.lastActivityAt.getTime(),
		t.reopenedAt?.getTime() ?? 0,
	);
	return now.getTime() - since >= settleAfterDays * DAY_MS;
}

export interface Sectioned {
	id: string;
	section: ThreadSection;
	lastActivityAt: Date;
}

export interface Unit<T extends Sectioned> {
	section: ThreadSection;
	threads: T[];
	lastActivityAt: Date;
}

/** One unit per thread; threads an agent started are flat siblings with units of their own (#1101 cat 10). */
export function unitsOf<T extends Sectioned>(rows: T[]): Unit<T>[] {
	const units: Unit<T>[] = rows.map((row) => ({
		section: row.section,
		threads: [row],
		lastActivityAt: row.lastActivityAt,
	}));
	return units.sort(
		(a, b) =>
			RANK[a.section] - RANK[b.section] ||
			b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
	);
}
