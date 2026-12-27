// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One status per thread from a closed set (#1101 category 2), with its reason.
 * Needs-you states outrank Working, Working outranks Waiting, Waiting outranks Done,
 * so a parent waiting on its children never hides a child that needs you.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { HOST_STOPS, THREAD_STATUSES } from "./thread-status-values.js";

export { HOST_STOPS, THREAD_STATUSES };

import { DateStringSchema } from "./common.js";
import { FailureModeSchema } from "./provider-failure.js";
import { isWorkflowLive } from "./state-semantics.js";
import type { InterruptCause, TurnCut } from "./thread-run.js";
import { INTERRUPT_CAUSES } from "./thread-run-values.js";
import { isNeedsYou } from "./thread-status-values.js";
import { StoppedBySchema } from "./thread-stops.js";

export const ThreadStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(THREAD_STATUSES),
);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

/** The operator's three buckets for every status that does not need them. */
export function bucketOf(
	s: ThreadStatus,
): "needs" | "working" | "waiting" | "done" {
	if (isNeedsYou(s)) return "needs";
	return s === "working" ? "working" : s === "waiting" ? "waiting" : "done";
}

export const HostStopSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(HOST_STOPS),
);
export type HostStop = z.infer<typeof HostStopSchema>;
/** The reason line each host stop reads under Blocked. */
export const HOST_STOP_WORDS: Readonly<Record<HostStop, string>> = {
	disk_full: "No disk space left for its worktree",
	folder_gone: "Its folder is gone",
	repo_failed: "A repository could not be opened",
};

/** What a Waiting thread waits on (#1101 category 2 item 3). */
export const WaitingOnSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("pr"),
			number: z.number().int().nullable(),
			until: z.enum(["checks_done", "review", "merged", "events"]),
		}),
		z.object({
			kind: z.literal("cron"),
			/** Five-field cron, host local time. */
			schedule: z.string(),
			nextAt: DateStringSchema.nullable(),
		}),
		z.object({ kind: z.literal("wake"), at: DateStringSchema }),
		/** A command the agent left running; its end takes the thread up again. */
		z.object({
			kind: z.literal("command"),
			command: z.string(),
			since: DateStringSchema,
		}),
	]),
);
export type WaitingOn = z.infer<typeof WaitingOnSchema>;

/** What settled a thread, as its row keeps it. Quiet days write nothing, so they are never stored. */
export const SettledBySchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("by", [
		z.object({ by: z.literal("person") }),
		/** Its last open pull request merged. */
		z.object({ by: z.literal("merge"), pr: z.number().int().nullable() }),
		/** An agent working in another thread; its title then, for when that thread is gone. */
		z.object({
			by: z.literal("thread"),
			id: z.string(),
			title: z.string().nullable(),
		}),
	]),
);
export type SettledBy = z.infer<typeof SettledBySchema>;

export const SettleEndsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		wakes: z.number().int().nonnegative(),
		watches: z.number().int().nonnegative(),
		/** When they ended; absent while the settle only says what it will end. */
		doneAt: DateStringSchema.optional(),
	}),
);
export type SettleEnds = z.infer<typeof SettleEndsSchema>;

/** Why a settled thread is settled, for the line above its message box. */
export const SettledInfoSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Null when it was settled before the reason was kept. */
		by: z.enum(["person", "merge", "thread", "quiet"]).nullable(),
		at: DateStringSchema,
		/** Merge only. */
		pr: z.number().int().optional(),
		/** Thread only: its title now, or its last known one with `gone`. */
		thread: z
			.object({
				id: z.string(),
				title: z.string().nullable(),
				gone: z.boolean(),
			})
			.optional(),
		/** Quiet only: the setting's days. */
		days: z.number().int().optional(),
		/** The settle this describes; a Reopen that names it leaves a newer one alone. */
		actionId: z.string().nullable(),
		/** Until then nothing it holds has ended, and Undo keeps all of it. */
		undoUntil: DateStringSchema.optional(),
		/** What it will end, or ended once it carries `doneAt`; absent when that is nothing. */
		ends: SettleEndsSchema.optional(),
	}),
);
export type SettledInfo = z.infer<typeof SettledInfoSchema>;

export const ThreadStatusInfoSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		status: ThreadStatusSchema,
		/** Waiting only: the nearest thing it waits on. */
		waitingOn: WaitingOnSchema.optional(),
		/** Working only: the last event is older than the stall threshold. */
		quietSince: DateStringSchema.optional(),
		/** Blocked or Limited: the provider stop behind it. */
		mode: FailureModeSchema.optional(),
		/** Blocked by paused automatic updates, not a provider stop. */
		paused: z.boolean().optional(),
		/** Blocked by the host, not the provider: no disk left for the worktree. */
		host: HostStopSchema.optional(),
		/** Failed because its PR's checks fail: a PR thread never reads Done then (#1193). */
		checks: z.object({ number: z.number().int().nullable() }).optional(),
		/** Interrupted only: the cut turn Resume continues (#1334 L3). */
		turnId: z.string().max(80).optional(),
		/** Interrupted only: what cut it, a restart or its agent's exit. */
		cause: z.enum(INTERRUPT_CAUSES).optional(),
		/** Interrupted by sign_in on a switch to another login: the login to sign in. */
		login: z
			.object({ harness: z.string(), agentInstance: z.string().nullable() })
			.optional(),
		/** Stopped only: the app or thread that did it; absent when it was the user. */
		stoppedBy: StoppedBySchema.optional(),
		/** Settled with nothing since: every surface reads Settled, not Done, after a reload (#1101 category 2). */
		settledAt: DateStringSchema.optional(),
		/** Read by id only, never on a list's rows. */
		settled: SettledInfoSchema.optional(),
	}),
);
export type ThreadStatusInfo = z.infer<typeof ThreadStatusInfoSchema>;

/** A Working thread with no event for this long reads "Working, quiet for N min". */
export const STALL_AFTER_MS = 5 * 60_000;

/** The turn an interruption cut, while it waits for Resume; a stored cause it does not know reads as a restart (#1334 L3). */
export function turnCutOf(row: {
	status: string;
	cutTurnId: string | null;
	cutCause: string | null;
	cutLogin?: string | null;
	harness?: string | null;
	agentInstance?: string | null;
}): TurnCut | null {
	if (!row.cutTurnId || isWorkflowLive(row.status)) return null;
	const cause = INTERRUPT_CAUSES.find((c) => c === row.cutCause) ?? "restart";
	const login = cause === "sign_in" ? cutLoginOf(row) : undefined;
	return { turnId: row.cutTurnId, cause, ...(login ? { login } : {}) };
}

/** Naming only an agent means its own login; naming neither keeps the thread's, as the run resolves it (#1398). */
function cutLoginOf(row: {
	cutLogin?: string | null;
	harness?: string | null;
	agentInstance?: string | null;
}): { harness: string; agentInstance: string | null } | undefined {
	if (!row.cutLogin) return undefined;
	let to: { harness?: unknown; agentInstance?: unknown };
	try {
		to = JSON.parse(row.cutLogin) ?? {};
	} catch {
		return undefined;
	}
	const named = typeof to.harness === "string" ? to.harness : undefined;
	const harness = named ?? row.harness;
	if (!harness) return undefined;
	const agentInstance =
		typeof to.agentInstance === "string"
			? to.agentInstance
			: named
				? null
				: (row.agentInstance ?? null);
	const own =
		harness === row.harness && agentInstance === (row.agentInstance ?? null);
	return own ? undefined : { harness, agentInstance };
}

export const STATUS_RANK: Record<ThreadStatus, number> = Object.fromEntries(
	THREAD_STATUSES.map((s, i) => [s, i]),
) as Record<ThreadStatus, number>;

/** The facts one status is read from; every field is the thread's own. */
export interface StatusFacts {
	live: boolean;
	/** The newest open ask's kind, durable tool asks included. */
	askKind: "permission" | "question" | "input" | "secret" | null;
	/** Workflow status: failed with no provider stop reads Failed. */
	failed: boolean;
	/** A provider stop: Blocked when `blocked`, else Limited. */
	stop: { blocked: boolean; mode?: z.infer<typeof FailureModeSchema> } | null;
	paused: boolean;
	/** The run stopped on the host before its agent started. */
	host?: HostStop | null;
	/** An ended run with a cut turn (`cutTurnId`, #1334 L3): Resume, not a fault, whatever standing it was put back to. */
	interrupted?: TurnCut | null;
	lastEventAt: Date;
	/** The last turn was stopped by the user, or the run was cancelled. */
	stopped?: boolean;
	waitingOn: WaitingOn | null;
	/** Its newest open PR's checks fail. */
	checksFailing?: { number: number | null } | null;
	/** The user answered an ask and the agent has not taken the answer up yet. */
	pickup?: boolean;
}

/** How long an answer reads Working before the agent takes it up; past it, the thread reads as it is. */
export const PICKUP_MS = 2 * 60_000;

/** The thread's one status from its facts (#1101 category 2). */
export function threadStatus(f: StatusFacts, now: Date): ThreadStatusInfo {
	if (f.askKind === "permission") return { status: "approval" };
	if (f.askKind) return { status: "question" };
	if (f.stop?.blocked)
		return { status: "blocked", ...(f.stop.mode ? { mode: f.stop.mode } : {}) };
	if (f.host && !f.live) return { status: "blocked", host: f.host };
	if (f.paused) return { status: "blocked", paused: true };
	if (f.live || f.pickup) {
		const quiet =
			f.live && now.getTime() - f.lastEventAt.getTime() >= STALL_AFTER_MS;
		return {
			status: "working",
			...(quiet ? { quietSince: f.lastEventAt.toISOString() } : {}),
		};
	}
	if (f.stop)
		return { status: "limited", ...(f.stop.mode ? { mode: f.stop.mode } : {}) };
	if (f.interrupted) return { status: "interrupted", ...f.interrupted };
	if (f.failed) return { status: "failed" };
	if (f.checksFailing) return { status: "failed", checks: f.checksFailing };
	if (f.stopped) return { status: "stopped" };
	if (f.waitingOn) return { status: "waiting", waitingOn: f.waitingOn };
	return { status: "done" };
}
