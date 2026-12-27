// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import {
	AccessLevelSchema,
	type AskKind,
	type CanonicalEvent,
	CanonicalEventSchema,
	DEFAULT_SETTLE_AFTER_DAYS,
	FailureModeSchema,
	HOST_STOPS,
	type HostStop,
	HostStopSchema,
	isBlockedMode,
	isWorkflowLive,
	isWorkflowTerminal,
	type PendingAsk,
	PICKUP_MS,
	PrChecksSchema,
	pendingAsks,
	projectAsks,
	SettledBySchema,
	type SettledInfo,
	SettleEndsSchema,
	type StoppedBy,
	TERMINAL_WORKFLOW_STATUSES,
	type ThreadAsks,
	type ThreadSection,
	type ThreadStatusInfo,
	type TurnCut,
	threadStatus,
	turnCutOf,
	type WaitingOn,
} from "@prismalens/wire";
import * as clock from "../host/clock.js";
import { Logger } from "../host/logger/index.js";
import { safeParseJsonObject } from "../shared/utils/json-utils.js";
import type { Prisma, Thread } from "../store/index.js";
import { PrismaService } from "../store/prisma/prisma.service.js";
import { AsksService } from "./asks/asks.service.js";
import { shownAsk } from "./asks/shown-ask.js";
import { OUTSTANDING } from "./outstanding.js";
import { stoppedByOf } from "./runs/stopped-by.js";
import { isSettled } from "./settled.js";
import { isQuiet, isUnseen, threadSection } from "./thread-sections.js";

const logger = new Logger({ context: "ThreadStatus" });

/** What the status reads from each thread's own row. */
export interface StatusRow {
	id: string;
	status: string;
	awaitingApprovalAt: Date | null;
	autoPause: string | null;
	lastActivityAt: Date;
	lastTurnOutcome?: string | null;
}

/**
 * When a thread's queued or running turn started: taken by a run, else queued.
 * Null for a job that ended or is held for later.
 */
export function turnStartOf(
	job: { status: string; runAt: Date; claimedAt: Date | null },
	now: Date,
): Date | null {
	if (job.status !== "pending" && job.status !== "running") return null;
	const start = job.claimedAt ?? job.runAt;
	return start <= now ? start : null;
}

/**
 * Each thread's one status (#1101 category 2), read in batches for the list: its open
 * asks (a durable tool ask counts after its run ends), its provider stop, and what it
 * waits on (a thread, a PR watch, an agent wake, a cron).
 */
/** How long an ask its run died inside stays on the thread's row, unopened. */
const ENDED_ASK_MS = 24 * 60 * 60 * 1000;
/** How an ask closes when its run ends under it, not by anyone's answer. */
const RUN_ENDED = new Set(["stopped", "restarted"]);

@Injectable()
export class ThreadStatusService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly asks: AsksService,
	) {}

	/** The same rules read through a transaction, for a write that depends on them. */
	within(tx: Prisma.TransactionClient): ThreadStatusService {
		return new ThreadStatusService(tx as unknown as PrismaService, this.asks);
	}

	async statuses(
		rows: StatusRow[],
		now = clock.date(),
	): Promise<Map<string, ThreadStatusInfo>> {
		const ids = rows.map((r) => r.id);
		const [askKinds, stops, hosts, waiting, pickups, failing, cut, turns] =
			await Promise.all([
				this.askKinds(rows),
				this.stops(ids),
				this.hostStops(rows),
				this.waitingOn(ids, now),
				this.pickups(rows, now),
				this.failingChecks(ids),
				this.cutTurns(rows),
				this.turnStarts(rows, now),
			]);
		const out = new Map<string, ThreadStatusInfo>();
		for (const r of rows)
			out.set(
				r.id,
				threadStatus(
					{
						live: isWorkflowLive(r.status),
						askKind: askKinds.get(r.id) ?? null,
						failed: r.status === "failed",
						stop: stops.get(r.id) ?? null,
						paused: !!r.autoPause,
						host: hosts.host.get(r.id) ?? null,
						interrupted: cut.get(r.id) ?? null,
						// The activity of the turn before says nothing about this one.
						lastEventAt: new Date(
							Math.max(
								r.lastActivityAt.getTime(),
								turns.get(r.id)?.getTime() ?? 0,
							),
						),
						waitingOn: waiting.get(r.id) ?? null,
						stopped:
							r.status === "cancelled" || r.lastTurnOutcome === "stopped",
						pickup: pickups.has(r.id),
						checksFailing: failing.get(r.id) ?? null,
					},
					now,
				),
			);
		await this.nameStoppers(out);
		return out;
	}

	/** Who stopped each thread that reads Stopped, when it wasn't the user, and whether it is still there. */
	private async nameStoppers(
		statuses: Map<string, ThreadStatusInfo>,
	): Promise<void> {
		const ids = [...statuses]
			.filter(([, info]) => info.status === "stopped")
			.map(([id]) => id);
		if (!ids.length) return;
		const rows = await this.prisma.thread.findMany({
			where: { id: { in: ids }, stoppedBy: { not: null } },
			select: { id: true, stoppedBy: true },
		});
		const found = rows.flatMap(({ id, stoppedBy }) => {
			const by = stoppedByOf(stoppedBy);
			return by ? [{ id, by }] : [];
		});
		if (!found.length) return;
		const named = (kind: StoppedBy["by"]) =>
			found.flatMap(({ by }) => (by.by === kind ? [by.id] : []));
		const [apps, threads] = await Promise.all([
			this.prisma.toolClient.findMany({
				where: { id: { in: named("app") }, removedAt: null },
				select: { id: true },
			}),
			this.prisma.thread.findMany({
				where: { id: { in: named("thread") } },
				select: { id: true },
			}),
		]);
		const there = new Set([...apps, ...threads].map((r) => r.id));
		for (const { id, by } of found) {
			const stoppedBy = there.has(by.id) ? by : { ...by, gone: true };
			statuses.set(id, { status: "stopped", stoppedBy });
		}
	}

	private async turnStarts(
		rows: StatusRow[],
		now: Date,
	): Promise<Map<string, Date>> {
		const live = rows.filter((r) => isWorkflowLive(r.status)).map((r) => r.id);
		if (!live.length) return new Map();
		const jobs = await this.prisma.job.findMany({
			where: { threadId: { in: live } },
			select: {
				threadId: true,
				status: true,
				runAt: true,
				claimedAt: true,
			},
		});
		return new Map(
			jobs.flatMap((j) => {
				const start = turnStartOf(j, now);
				return start ? [[j.threadId, start] as const] : [];
			}),
		);
	}

	/**
	 * The newest open ask's kind per thread: a live run's asks from its record, and
	 * a PrismaLens tool's open asks from their table, which outlive the run.
	 */
	private async askKinds(rows: StatusRow[]): Promise<Map<string, AskKind>> {
		const out = new Map<string, AskKind>();
		const live = rows
			.filter((r) => isWorkflowLive(r.status) && r.awaitingApprovalAt)
			.map((r) => r.id);
		if (live.length) {
			const byThread = await this.askEvents(live);
			for (const id of live)
				out.set(
					id,
					pendingAsks(id, byThread.get(id) ?? []).at(-1)?.kind ?? "permission",
				);
		}
		const tool = await this.prisma.toolAsk.findMany({
			where: { threadId: { in: rows.map((r) => r.id) }, status: "open" },
			orderBy: { openedAt: "asc" },
			select: { askId: true, threadId: true, ask: true },
		});
		for (const t of tool)
			if (!out.has(t.threadId))
				out.set(t.threadId, shownAsk(t.threadId, t.askId, t.ask).kind);
		return out;
	}

	/**
	 * Finished threads whose newest answered tool ask came after their last activity,
	 * inside PICKUP_MS: the answer resumes them, so they read Working until it does.
	 */
	private async pickups(rows: StatusRow[], now: Date): Promise<Set<string>> {
		const ended = rows.filter((r) => !isWorkflowLive(r.status));
		if (!ended.length) return new Set();
		const answered = await this.prisma.toolAsk.findMany({
			where: {
				threadId: { in: ended.map((r) => r.id) },
				outcome: "answered",
				closedAt: { gte: new Date(now.getTime() - PICKUP_MS) },
			},
			select: { threadId: true, closedAt: true },
		});
		const last = new Map(ended.map((r) => [r.id, r.lastActivityAt.getTime()]));
		// The answer's own event may bump the activity; a second's slack keeps it the newest.
		return new Set(
			answered
				.filter(
					(a) =>
						a.closedAt &&
						a.closedAt.getTime() + 1_000 >= (last.get(a.threadId) ?? 0),
				)
				.map((a) => a.threadId),
		);
	}

	private async askEvents(ids: string[]) {
		const rows = await this.prisma.threadEvent.findMany({
			where: {
				foldedBy: null,
				threadId: { in: ids },
				OR: [
					{ event: { contains: '"kind":"permission_' } },
					{ event: { contains: '"kind":"ask_' } },
				],
			},
			orderBy: { seq: "asc" },
			select: { threadId: true, event: true },
		});
		const byThread = new Map<string, CanonicalEvent[]>();
		for (const r of rows) {
			const parsed = CanonicalEventSchema.safeParse(JSON.parse(r.event));
			if (!parsed.success) continue;
			const list = byThread.get(r.threadId) ?? [];
			list.push(parsed.data);
			byThread.set(r.threadId, list);
		}
		return byThread;
	}

	/** Failed threads the host stopped before their agent started (`endReason`, #1101). */
	private async hostStops(
		rows: StatusRow[],
	): Promise<{ host: Map<string, HostStop> }> {
		const failed = rows.filter((r) => r.status === "failed").map((r) => r.id);
		if (!failed.length) return { host: new Map() };
		const found = await this.prisma.thread.findMany({
			where: { id: { in: failed }, endReason: { in: [...HOST_STOPS] } },
			select: { id: true, endReason: true },
		});
		return {
			host: new Map(
				found.flatMap((r) => {
					const host = HostStopSchema.safeParse(r.endReason);
					return host.success ? [[r.id, host.data] as const] : [];
				}),
			),
		};
	}

	/** Threads whose turn an interruption cut, whatever standing they were put back to (#1334 L3). */
	private async cutTurns(rows: StatusRow[]): Promise<Map<string, TurnCut>> {
		const ended = rows
			.filter((r) => !isWorkflowLive(r.status))
			.map((r) => r.id);
		if (!ended.length) return new Map();
		const found = await this.prisma.thread.findMany({
			where: { id: { in: ended }, cutTurnId: { not: null } },
			select: {
				id: true,
				status: true,
				cutTurnId: true,
				cutCause: true,
				cutLogin: true,
				harness: true,
				agentInstance: true,
			},
		});
		return new Map(
			found.flatMap((r) => {
				const cut = turnCutOf(r);
				return cut ? [[r.id, cut] as const] : [];
			}),
		);
	}

	/** A finished thread's provider stop, from its newest `limit` wake (L4's record, #1101). */
	private async stops(ids: string[]) {
		const out = new Map<
			string,
			{ blocked: boolean; mode?: ReturnType<typeof FailureModeSchema.parse> }
		>();
		if (!ids.length) return out;
		// The status filter is in this one query: a nested select is a second read, null once the thread is deleted.
		const rows = await this.prisma.threadWake.findMany({
			where: {
				threadId: { in: ids },
				kind: "limit",
				thread: { status: { in: [...TERMINAL_WORKFLOW_STATUSES] } },
			},
			orderBy: { createdAt: "desc" },
			select: { threadId: true, state: true, payload: true },
		});
		const seen = new Set<string>();
		for (const r of rows) {
			if (seen.has(r.threadId)) continue;
			seen.add(r.threadId);
			let payload: { mode?: unknown; gaveUp?: unknown; blocked?: unknown } = {};
			try {
				payload = JSON.parse(r.payload ?? "{}") as typeof payload;
			} catch {
				payload = {};
			}
			const stopped = payload.gaveUp === true || payload.blocked === true;
			if (r.state !== "pending" && !(r.state === "skipped" && stopped))
				continue;
			const mode = FailureModeSchema.safeParse(payload.mode);
			out.set(r.threadId, {
				// Retries that gave up no longer resume by themselves: Blocked, as the dock says (#1101 cat 2).
				blocked:
					payload.blocked === true ||
					payload.gaveUp === true ||
					isBlockedMode(mode.data),
				...(mode.success ? { mode: mode.data } : {}),
			});
		}
		return out;
	}

	/** Threads whose newest PR is open with failing checks, by its number. */
	private async failingChecks(
		ids: string[],
	): Promise<Map<string, { number: number | null }>> {
		const out = new Map<string, { number: number | null }>();
		if (!ids.length) return out;
		const rows = await this.prisma.pullRequest.findMany({
			where: { threadId: { in: ids } },
			orderBy: { createdAt: "desc" },
			select: {
				threadId: true,
				number: true,
				state: true,
				checks: true,
			},
		});
		const seen = new Set<string>();
		for (const r of rows) {
			if (seen.has(r.threadId)) continue;
			seen.add(r.threadId);
			const checks = PrChecksSchema.safeParse(
				safeParseJsonObject(r.checks),
			).data;
			if (r.state === "open" && checks?.state === "failing")
				out.set(r.threadId, { number: r.number });
		}
		return out;
	}

	/** What each thread waits on, the most specific first: a PR, a command, a wake, a cron. A thread is never waited on (#1101 cat 2). */
	private async waitingOn(
		ids: string[],
		now: Date,
	): Promise<Map<string, WaitingOn>> {
		const out = new Map<string, WaitingOn>();
		if (!ids.length) return out;
		const [watches, wakes, crons, commands] = await Promise.all([
			// A subscription a person or the agent made; an automatic one is not a wait (#1179).
			this.prisma.prSubscription.findMany({
				where: {
					threadId: { in: ids },
					state: "active",
					stoppedAt: null,
					createdBy: { not: "auto" },
					OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
				},
				orderBy: { createdAt: "asc" },
				select: { threadId: true, prId: true, legacyUntil: true },
			}),
			this.prisma.threadWake.findMany({
				where: {
					threadId: { in: ids },
					kind: "agent",
					state: "pending",
					stoppedAt: null,
				},
				orderBy: { at: "asc" },
			}),
			this.prisma.cronJob.findMany({
				where: {
					threadId: { in: ids },
					stoppedAt: null,
					pausedAt: null,
					OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
				},
				orderBy: { nextAt: "asc" },
			}),
			this.commandsAwaited(ids),
		]);
		const prs = await this.prisma.pullRequest.findMany({
			where: { id: { in: watches.map((w) => w.prId) } },
			select: { id: true, number: true },
		});
		const prNumber = new Map(prs.map((p) => [p.id, p.number]));
		for (const id of ids) {
			const watch = watches.find((w) => w.threadId === id);
			if (watch) {
				out.set(id, {
					kind: "pr",
					number: prNumber.get(watch.prId) ?? null,
					// A migrated watch still waits for what it was set to wait for (D22).
					until:
						watch.legacyUntil === "checks_done" ||
						watch.legacyUntil === "review" ||
						watch.legacyUntil === "merged"
							? watch.legacyUntil
							: "events",
				});
				continue;
			}
			const command = commands.find((c) => c.threadId === id);
			if (command) {
				out.set(id, {
					kind: "command",
					command: command.command,
					since: command.startedAt.toISOString(),
				});
				continue;
			}
			const wake = wakes.find((w) => w.threadId === id);
			if (wake) {
				out.set(id, { kind: "wake", at: wake.at.toISOString() });
				continue;
			}
			const cron = crons.find((c) => c.threadId === id);
			if (cron)
				out.set(id, {
					kind: "cron",
					schedule: cron.schedule,
					nextAt: cron.nextAt?.toISOString() ?? null,
				});
		}
		return out;
	}

	/** Commands still running, and those whose end has not reached the agent yet, oldest first. */
	private async commandsAwaited(ids: string[]) {
		const ended = await this.prisma.threadWake.findMany({
			where: {
				threadId: { in: ids },
				kind: "command",
				state: "pending",
				stoppedAt: null,
			},
			select: { id: true },
		});
		return this.prisma.threadCommand.findMany({
			where: {
				threadId: { in: ids },
				OR: [{ state: "running" }, { id: { in: ended.map((w) => w.id) } }],
			},
			orderBy: { startedAt: "asc" },
			select: { threadId: true, command: true, startedAt: true },
		});
	}

	/** Each named thread's status, for surfaces outside the list (#1101 category 2). */
	async byIds(ids: string[], now = clock.date()) {
		const rows = await this.prisma.thread.findMany({
			where: { id: { in: ids } },
			select: {
				id: true,
				status: true,
				awaitingApprovalAt: true,
				autoPause: true,
				lastTurnOutcome: true,
				lastActivityAt: true,
				updatedAt: true,
				settledAt: true,
				settledBy: true,
				settleEnds: true,
				settleActionId: true,
				teardownAt: true,
				reopenedAt: true,
				createdAt: true,
				startedAt: true,
				completedAt: true,
				autoResume: true,
				autoSettle: true,
				limitResetsAt: true,
				lastVisitedAt: true,
			},
		});
		const map = await this.statuses(
			rows.map((r) => ({
				...r,
				lastActivityAt: r.lastActivityAt ?? r.updatedAt,
			})),
			now,
		);
		const days = await readSettleAfterDays(this.prisma);
		const resting = rows.filter((r) => !isWorkflowLive(r.status));
		const quiet = new Map(
			(
				await sectionThreads(
					this.prisma,
					this,
					resting.filter(
						(r) =>
							!isSettled(r) &&
							isQuiet(
								{ ...r, lastActivityAt: r.completedAt ?? r.createdAt },
								now,
								days,
							),
					),
					now,
					days,
				)
			)
				.filter((t) => t.section === "settled")
				.map((t) => [t.id, t]),
		);
		const settlers = await this.settlersOf(resting);
		for (const r of resting) {
			const info = map.get(r.id);
			if (!info || info.status === "approval" || info.status === "question")
				continue;
			const settled = settledInfo(
				r,
				quiet.get(r.id)?.lastActivityAt,
				days,
				settlers,
			);
			if (settled) map.set(r.id, { ...info, settledAt: settled.at, settled });
		}
		return { statuses: Object.fromEntries(map) };
	}
	private async settlersOf(rows: ReadonlyArray<{ settledBy: string | null }>) {
		const ids = new Set(
			rows.flatMap((r) => {
				const why = settledByOf(r);
				return why?.by === "thread" ? [why.id] : [];
			}),
		);
		const found = ids.size
			? await this.prisma.thread.findMany({
					where: { id: { in: [...ids] } },
					select: { id: true, title: true },
				})
			: [];
		return new Map(found.map((t) => [t.id, t.title]));
	}

	/** Every open ask across threads, oldest first, for the list's rows (#1101 category 8). */
	async openAsks(): Promise<ThreadAsks> {
		const [live, tool] = await Promise.all([
			this.prisma.thread.findMany({
				where: { awaitingApprovalAt: { not: null }, archivedAt: null },
				select: { id: true, status: true },
			}),
			this.prisma.toolAsk.findMany({
				where: { status: "open" },
				select: { threadId: true },
			}),
		]);
		const ids = new Set([
			...live.filter((r) => isWorkflowLive(r.status)).map((r) => r.id),
			...tool.map((t) => t.threadId),
		]);
		const threads = await this.prisma.thread.findMany({
			where: { id: { in: [...ids] } },
			select: { id: true, status: true, accessLevel: true },
		});
		const out: ThreadAsks["asks"] = [];
		for (const t of threads) {
			const asks: PendingAsk[] = await this.asks
				.pending(t.id)
				.catch((e): PendingAsk[] => {
					logger.warn(
						`Could not read the asks of thread ${t.id}: ${e instanceof Error ? e.name : "unknown error"}`,
					);
					return [];
				});
			const ended = !isWorkflowLive(t.status);
			for (const ask of asks) {
				out.push({
					ask: shownAsk(t.id, ask.askId, ask),
					// Only a durable tool ask stays answerable once its run ends (#1101 cat 8 item 5).
					ended: ended && ask.source.kind !== "tool",
					accessLevel: AccessLevelSchema.safeParse(t.accessLevel).data ?? null,
				});
			}
		}
		// A run that ended inside its ask (its agent died, or it was stopped) leaves that ask
		// unanswered: the row shows it as ended, for the last run, until settled (#1101 cat 8 item 5).
		const listed = new Set(out.map((a) => a.ask.threadId));
		const since = new Date(clock.now() - ENDED_ASK_MS);
		const endedRuns = (
			await this.prisma.thread.findMany({
				where: {
					archivedAt: null,
					settledAt: null,
					updatedAt: { gte: since },
				},
				select: {
					id: true,
					status: true,
					accessLevel: true,
					startedAt: true,
				},
			})
		).filter((r) => !isWorkflowLive(r.status) && !listed.has(r.id));
		if (endedRuns.length) {
			const byThread = await this.askEvents(endedRuns.map((r) => r.id));
			for (const r of endedRuns)
				for (const { ask } of projectAsks(
					r.id,
					byThread.get(r.id) ?? [],
				).filter(
					(a) =>
						(!a.closed || RUN_ENDED.has(a.closed.outcome)) &&
						// Only the last run's asks: an earlier run's stop is history.
						(!r.startedAt ||
							Date.parse(a.ask.openedAt) >= r.startedAt.getTime()),
				))
					out.push({
						ask: shownAsk(r.id, ask.askId, ask),
						ended: true,
						accessLevel:
							AccessLevelSchema.safeParse(r.accessLevel).data ?? null,
					});
		}
		out.sort((a, b) => a.ask.openedAt.localeCompare(b.ask.openedAt));
		return { asks: out };
	}
}

/** What a thread's section is read from: its own row. */
export type SectionRow = Pick<
	Thread,
	| "id"
	| "status"
	| "createdAt"
	| "startedAt"
	| "completedAt"
	| "awaitingApprovalAt"
	| "autoPause"
	| "autoResume"
	| "autoSettle"
	| "limitResetsAt"
	| "lastTurnOutcome"
	| "lastVisitedAt"
	| "settledAt"
	| "reopenedAt"
>;

/** The quiet days the person set, or the default. */
export async function readSettleAfterDays(
	prisma: Pick<PrismaService, "setting">,
): Promise<number> {
	const row = await prisma.setting.findUnique({
		where: { key: "threads.list" },
	});
	const v = safeParseJsonObject(row?.value ?? null)?.settleAfterDays;
	return typeof v === "number" && v >= 1 ? v : DEFAULT_SETTLE_AFTER_DAYS;
}

export const settledByOf = (r: Pick<Thread, "settledBy">) =>
	SettledBySchema.safeParse(safeParseJsonObject(r.settledBy)).data;

export const settleEndsOf = (r: Pick<Thread, "settleEnds">) =>
	SettleEndsSchema.safeParse(safeParseJsonObject(r.settleEnds)).data;

/** Why this thread is settled; `quietAt` is its last activity when quiet days alone settled it. */
function settledInfo(
	r: Pick<
		Thread,
		| "settledAt"
		| "lastActivityAt"
		| "updatedAt"
		| "settledBy"
		| "settleEnds"
		| "settleActionId"
		| "teardownAt"
		| "reopenedAt"
	>,
	quietAt: Date | undefined,
	days: number,
	/** Titles of the threads whose agents settled one; a missing id is a deleted thread. */
	settlers: ReadonlyMap<string, string | null>,
): SettledInfo | null {
	const ends = settleEndsOf(r);
	const actionId = r.settleActionId;
	if (r.settledAt && isSettled(r)) {
		const why = settledByOf(r);
		const merged = why?.by === "merge" ? why.pr : null;
		return {
			actionId,
			by: why?.by ?? null,
			at: r.settledAt.toISOString(),
			...(ends ? { ends } : {}),
			...(merged !== null ? { pr: merged } : {}),
			...(why?.by === "thread"
				? {
						thread: {
							id: why.id,
							title: settlers.get(why.id) ?? why.title,
							gone: !settlers.has(why.id),
						},
					}
				: {}),
			...(r.teardownAt ? { undoUntil: r.teardownAt.toISOString() } : {}),
		};
	}
	if (!quietAt) return null;
	const from = Math.max(quietAt.getTime(), r.reopenedAt?.getTime() ?? 0);
	// What ended before the thread's last activity was an earlier settle's.
	const own = ends?.doneAt && Date.parse(ends.doneAt) >= from;
	return {
		actionId,
		...(own ? { ends } : {}),
		by: "quiet",
		at: new Date(from + days * 86_400_000).toISOString(),
		days,
	};
}

/** Ids one lookup names at most. */
export const LOOKUP_IDS = 500;

export function inBatches<T>(rows: readonly T[], size = LOOKUP_IDS): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
	return out;
}

export interface SectionedThread<T> {
	row: T;
	id: string;
	lastActivityAt: Date;
	unseen: boolean;
	state: ThreadStatusInfo | undefined;
	section: ThreadSection;
}

/** Each thread with its status and section: the one reading behind the feed, a group's counts and its order. */
export async function sectionThreads<T extends SectionRow>(
	prisma: Pick<PrismaService, "thread" | "threadEvent">,
	status: ThreadStatusService | undefined,
	all: readonly T[],
	now: Date,
	settleAfterDays: number,
): Promise<SectionedThread<T>[]> {
	const out: SectionedThread<T>[] = [];
	for (const rows of inBatches(all)) {
		const lastEvents = await prisma.threadEvent.groupBy({
			by: ["threadId"],
			where: { threadId: { in: rows.map((r) => r.id) } },
			_max: { createdAt: true },
		});
		const lastEventAt = new Map(
			lastEvents.map((e) => [e.threadId, e._max.createdAt]),
		);
		const active = rows.map((row) => ({
			...row,
			lastActivityAt: activityOf(row, lastEventAt.get(row.id)),
		}));
		const statuses =
			(await status?.statuses(active, now)) ??
			new Map<string, ThreadStatusInfo>();
		const holding = await holdingWork(
			prisma,
			active.filter(
				(r) => r.autoSettle !== "never" && isQuiet(r, now, settleAfterDays),
			),
		);
		for (const [i, r] of active.entries()) {
			const facts = { ...r, holdsWork: holding.has(r.id) };
			const state = statuses.get(r.id);
			out.push({
				row: rows[i] as T,
				id: r.id,
				lastActivityAt: r.lastActivityAt,
				unseen: isUnseen(facts),
				state,
				section: threadSection(facts, now, settleAfterDays, state?.status),
			});
		}
	}
	return out;
}

/** Of these quiet threads, the ones that still owe work, in one query (#1334 L2). */
export async function holdingWork(
	prisma: Pick<PrismaService, "thread">,
	rows: { id: string }[],
): Promise<Set<string>> {
	if (!rows.length) return new Set();
	const held = await prisma.thread.findMany({
		where: { id: { in: rows.map((r) => r.id) }, OR: OUTSTANDING },
		select: { id: true },
	});
	return new Set(held.map((r) => r.id));
}

function activityOf(
	row: SectionRow,
	lastEventAt: Date | null | undefined,
): Date {
	let at = row.createdAt;
	for (const d of [
		row.startedAt,
		row.completedAt,
		row.awaitingApprovalAt,
		lastEventAt,
	])
		if (d && d > at) at = d;
	return at;
}
