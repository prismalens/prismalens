// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How a thread's one status reads (#1101 category 2): a word, a shape and a colour,
 * and the reason line under it. Agent text stays plain strings for text nodes.
 */
import {
	FAILURE_NEEDS_MS,
	HOST_STOPS,
	interruptedStatus,
	isNeedsYou,
	isWorkflowLive,
	limitedResumesItself,
	type PendingAsk,
	type ThreadRow,
	type ThreadStatus,
	type ThreadStatusInfo,
	type WaitingOn,
} from "@prismalens/contracts";
import { useSyncExternalStore } from "react";
import type { MarkState } from "@/components/kit/marks";
import { relTime, spanWord } from "@/components/kit/rel-time";
import { stopMode, stopRowWords } from "@/lib/provider-stop";
import { stopCause } from "@/lib/stop-causes";
import { threadFailureLine } from "./failure-words";
import { stoppedWords } from "./stopped-by";

/**
 * A row's status: the server's, or, for a row from before it sent one, read from
 * the fields every row has.
 */
export function statusOf(t: ThreadRow): ThreadStatusInfo {
	if (t.state) return t.state;
	const live = isWorkflowLive(t.status);
	if (t.waitingAsk)
		return {
			status: t.waitingAsk.kind === "permission" ? "approval" : "question",
		};
	if (live && t.awaitingApprovalAt) return { status: "approval" };
	if (t.limit) {
		const words = stopRowWords(t.limit);
		return {
			status: words.state,
			...(t.limit.mode ? { mode: t.limit.mode } : {}),
		};
	}
	if (t.paused) return { status: "blocked", paused: true };
	if (live) return { status: "working" };
	if (t.status === "failed") return { status: "failed" };
	if (t.status === "cancelled") return { status: "stopped" };
	return { status: "done" };
}

const clock = new Intl.DateTimeFormat(undefined, {
	hour: "numeric",
	minute: "2-digit",
});
const formatClock = (at: string) => clock.format(new Date(at));

/** cronstrue loads on the first cron wait shown, off every page's first paint; until then the raw schedule. */
let cronstrue: typeof import("cronstrue").default | null = null;
const cronHeard = new Set<() => void>();
export const loadCronWords = () =>
	import("cronstrue").then((m) => {
		cronstrue = m.default;
		for (const heard of cronHeard) heard();
	});
const hearCron = (heard: () => void) => {
	cronHeard.add(heard);
	return () => {
		cronHeard.delete(heard);
	};
};
const cronReady = () => cronstrue !== null;
/** Redraws its component when the cron words land; for any that draws `cronWords` or a status reason. */
export const useCronWords = () =>
	useSyncExternalStore(hearCron, cronReady, () => false);
/** A cron expression in words, once `loadCronWords` has landed. */
export function cronWords(schedule: string): string {
	if (!cronstrue) loadCronWords().catch(() => {});
	try {
		if (cronstrue)
			return cronstrue.toString(schedule, { use24HourTimeFormat: false });
	} catch {
		// An expression cronstrue cannot read.
	}
	return `Cron ${schedule}`;
}

/** "Waiting on thread Fix 502s", "Watching PR #331 checks", "Every 30 minutes, next 2:10 PM", "Wake at 3:40 PM". */
export function waitingLine(
	w: WaitingOn,
	at: (iso: string) => string = formatClock,
): string {
	switch (w.kind) {
		case "pr": {
			const pr = w.number === null ? "a PR" : `PR #${w.number}`;
			if (w.until === "events") return `Subscribed to ${pr}`;
			return w.until === "merged"
				? `Watching ${pr} until merged`
				: w.until === "review"
					? `Watching ${pr} for review`
					: `Watching ${pr} checks`;
		}
		case "cron":
			return w.nextAt
				? `${cronWords(w.schedule)}, next ${at(w.nextAt)}`
				: cronWords(w.schedule);
		case "wake":
			return `Wakes ${at(w.at)}`;
	}
}

/** Minutes since a stalled Working run's last event, rounded down, at least 1. */
export function quietMinutes(since: string, now: number): number {
	return Math.max(1, Math.floor((now - Date.parse(since)) / 60_000));
}

/**
 * The reason a status carries, in one short line; null when the status says it all.
 * Working with no quiet time leaves the line to the agent's live step.
 */
export function statusReason(
	t: ThreadRow,
	info: ThreadStatusInfo,
	now: number,
	at: (iso: string) => string = formatClock,
): string | null {
	switch (info.status) {
		case "approval":
		case "question":
			return t.waitingAsk?.title ?? null;
		case "blocked":
			if (info.paused) {
				const why = stopCause(t.paused?.reason ?? "ceiling");
				return `${why.head}: ${why.name}`;
			}
			if (info.host) return stopCause(info.host).name;
			// Blocked names its cause, never a time: a stop whose retries gave up won't resume.
			return t.limit ? stopCause(stopMode(t.limit)).name : null;
		case "limited":
			return t.limit ? stopRowWords(t.limit, at).detail : null;
		case "working":
			return info.quietSince && now
				? `Working, quiet for ${quietMinutes(info.quietSince, now)} min`
				: null;
		case "waiting":
			return info.waitingOn ? waitingLine(info.waitingOn, at) : null;
		case "failed":
			if (info.checks)
				return info.checks.number
					? `Checks failing on PR #${info.checks.number}`
					: "Checks failing on its PR";
			return threadFailureLine(t);
		case "interrupted":
			return interruptedStatus(info.cause);
		case "stopped":
			return stoppedWords(info.stoppedBy);
		case "done":
			return null;
	}
}

/** A reason the row draws as the reason mark and a short token; `words` is its hint. */
export type ReasonToken = {
	mark: MarkState<"reason">;
	token: string | null;
	words: string;
};

/**
 * A list row's reason, one fact: an icon and token where the reason has a shape, words where
 * it is a cause, and null where the status icon already says it ("Run failed", "Stopped by you").
 */
export function rowReason(
	t: ThreadRow,
	info: ThreadStatusInfo,
	now: number,
	at: (iso: string) => string = formatClock,
): ReasonToken | { mark?: never; words: string } | null {
	const words = statusReason(t, info, now, at);
	if (!words) return null;
	switch (info.status) {
		case "waiting": {
			const w = info.waitingOn;
			if (!w) return { words };
			if (w.kind === "pr")
				return {
					mark: w.until === "checks_done" ? "checks" : w.until,
					token: w.number === null ? null : `#${w.number}`,
					words,
				};
			if (w.kind === "cron")
				return { mark: "repeat", token: w.nextAt ? at(w.nextAt) : null, words };
			return { mark: "wake", token: at(w.at), words };
		}
		case "working":
			return info.quietSince
				? {
						mark: "quiet",
						token: `${quietMinutes(info.quietSince, now)}m`,
						words,
					}
				: { words };
		case "failed":
			if (info.checks)
				return {
					mark: "failing",
					token: info.checks.number ? `#${info.checks.number}` : null,
					words,
				};
			return t.error?.trim() ? { words } : null;
		case "stopped":
		case "done":
			return null;
		default:
			return { words };
	}
}

export function isAskStatus(status: ThreadStatus): boolean {
	return status === "approval" || status === "question";
}

/**
 * Open asks and this device's answers can arrive ahead of the feed or status
 * query (#1101 categories 2, 8).
 */
export function statusWithAsks(
	threadId: string,
	info: ThreadStatusInfo,
	answered: readonly { threadId: string; askId: string }[],
	openAsks: readonly Pick<PendingAsk, "askId" | "kind" | "openedAt">[],
	/** The ask `info` itself speaks of: a new one is not the one just answered. */
	waitingId?: string,
	/** When the thread last did anything, as the read that gave `info` had it. */
	readAt?: string,
): ThreadStatusInfo {
	const asking = isAskStatus(info.status);
	const live = asking || info.status === "working" || info.status === "waiting";
	const mine = new Set(
		answered.filter((a) => a.threadId === threadId).map((a) => a.askId),
	);
	// An ended thread's ask counts only when it is newer than that end: else it is the older read.
	const ask = openAsks.find(
		(a) => !mine.has(a.askId) && (live || (!!readAt && a.openedAt > readAt)),
	);
	if (ask)
		return { status: ask.kind === "permission" ? "approval" : "question" };
	const answeredIt = waitingId ? mine.has(waitingId) : mine.size > 0;
	return asking && answeredIt ? { status: "working" } : info;
}

/** A thread that needs you now: asks, stops, and a failure until it is settled or a day old. */
export function needsYouNow(
	t: ThreadRow,
	info = statusOf(t),
	now = Date.now(),
): boolean {
	if (isAskStatus(info.status)) return true;
	if (rowSettled(t)) return false;
	// The server holds the facts that rule a wait (auto-resume, its reset); a row read with them follows it.
	if (info.status === "limited" && t.section) return t.section === "needs";
	if (info.status === "limited")
		return !limitedResumesItself({
			autoResume: !!t.limit?.nextAttemptAt,
			resetKnown: !!t.limit?.resetsAt,
		});
	return (
		isNeedsYou(info.status) &&
		(info.status !== "failed" ||
			t.unseen ||
			now - Date.parse(t.lastActivityAt) < FAILURE_NEEDS_MS)
	);
}

/** How long a running thread has worked: "<1m", "12m", "1h 11m". */
export function elapsedWord(ms: number): string {
	return spanWord(ms);
}

/** A row's age in the kit's one relative format; a server clock ahead of this one reads "now", never "in 2m" (#1101). */
export function ageWord(at: number, now: number): string {
	return relTime(at, now, { past: true });
}

/** A run's own status before the server's status arrives: the same closed set. */
export function runStatusInfo(
	status: string,
	endReason?: string | null,
): ThreadStatusInfo {
	if (status === "pending" || status === "running")
		return { status: "working" };
	// A restart or a stop is not a fault: each reads as its thread's row does.
	if (status === "failed")
		return {
			status:
				endReason === "interrupted"
					? "interrupted"
					: endReason === "limited"
						? "limited"
						: endReason === "blocked" ||
								(HOST_STOPS as readonly string[]).includes(endReason ?? "")
							? "blocked"
							: "failed",
		};
	return status === "cancelled" ? { status: "stopped" } : { status: "done" };
}

/** The reason a status carries from its info alone, for surfaces with no list row (the header, the roster). */
export function infoReason(info: ThreadStatusInfo, now: number): string | null {
	if (info.status === "working" && info.quietSince && now)
		return `Working, quiet for ${quietMinutes(info.quietSince, now)} min`;
	if (info.status === "waiting" && info.waitingOn)
		return waitingLine(info.waitingOn);
	if (info.status === "blocked" && info.paused)
		return stopCause("ceiling").head;
	if (info.status === "blocked" && info.host) return stopCause(info.host).name;
	if ((info.status === "blocked" || info.status === "limited") && info.mode)
		return stopRowWords({ mode: info.mode, resetsAt: null }).detail;
	if (info.status === "stopped") return stoppedWords(info.stoppedBy);
	return null;
}

/** What a row's own Settle reads: its run, its settle time and whether it waits on an answer. */
export type SettleFields = Pick<ThreadRow, "status" | "settledAt"> &
	Partial<
		Pick<ThreadRow, "section" | "state" | "waitingAsk" | "awaitingApprovalAt">
	>;

/** Settled by its row's section: activity newer than settledAt brings a thread back (#1101 cat 2.2). */
export const rowSettled = (t: Pick<SettleFields, "section" | "settledAt">) =>
	t.section ? t.section === "settled" : !!t.settledAt;

/** Messages held on a stopped thread, in words; null when nothing waits or nothing holds them. */
export function heldLine(t: Pick<ThreadRow, "line">): string | null {
	const n = t.line?.paused ? t.line.waiting : 0;
	return n ? `${n} ${n === 1 ? "message" : "messages"} waiting` : null;
}

/**
 * The state a thread shows everywhere: one at rest in Settled reads Settled, as its header does,
 * and one at rest with messages held says how many wait. An ask, a stop, a failure or a run wins.
 */
export const shownStatus = (
	t: Pick<SettleFields, "section" | "settledAt"> & Pick<ThreadRow, "line">,
	status: ThreadStatus,
): ThreadStatus | "settled" | "paused" => {
	const rests = status === "done" || status === "stopped";
	if (rests && rowSettled(t)) return "settled";
	return (rests || status === "waiting") && heldLine(t) ? "paused" : status;
};

/** A row offers Settle when it is idle, not settled and not waiting on the reader's answer. */
export function rowSettleable(t: SettleFields): boolean {
	const asks =
		t.state?.status ??
		(t.waitingAsk
			? t.waitingAsk.kind === "permission"
				? "approval"
				: "question"
			: isWorkflowLive(t.status) && t.awaitingApprovalAt
				? "approval"
				: null);
	return (
		!isWorkflowLive(t.status) &&
		!rowSettled(t) &&
		asks !== "approval" &&
		asks !== "question"
	);
}
