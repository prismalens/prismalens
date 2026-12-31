// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
	AccessLevelSchema,
	type AllowedAsk,
	type BuiltInJob,
	LIVE_WORKFLOW_STATUSES,
	SCHEDULE_LEVEL_UNREAD,
	type Schedule as ScheduleDto,
	type ScheduledRun,
	type ScheduleInput,
	type ScheduleSubject,
	type ScheduleTick as ScheduleTickDto,
	type TickOutcome,
} from "@prismalens/wire";
import {
	automaticRunNotice,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { missingInstance } from "../../agents/harness/agent-instance.service.js";
import {
	type HarnessService,
	HarnessSettingsError,
	type Readiness,
} from "../../agents/harness/harness.service.js";
import type { RuntimeLifecycleService } from "../../bootstrap/lifecycle/runtime-lifecycle.service.js";
import * as clock from "../../host/clock.js";
import { atStop, every, inOrder, once } from "../../host/lifetime.js";
import { Logger } from "../../host/logger/index.js";
import { oneAtATime } from "../../host/turns.js";
import { shownFullName } from "../../projects/repositories/serialize-repository.js";
import type { Prisma } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import type { DispatchService } from "../../threads/dispatch/dispatch.service.js";
import {
	CanonicalBusy,
	canonical,
	sameAsDisk,
} from "../../threads/dispatch/folder-lock.js";
import {
	type JobDelegate,
	PrismaJobStore,
	SCHEDULED_KIND,
} from "../../threads/dispatch/job-store.js";
import type { OpeningJob } from "../../threads/dispatch/message-origin.js";
import {
	isGrouped,
	jobRepos,
	type PickedRoot,
	pickRoots,
	ROOTS_PROJECT,
	RootChoiceError,
	saveScheduleRoots,
	saveThreadRoots,
} from "../../threads/thread-roots.js";
import { isUnseen } from "../../threads/thread-sections.js";
import type { CronService } from "../cron/cron.service.js";
import type { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { allowedAsks } from "./allowed-asks.js";
import { type Decision, decide } from "./decide.js";
import {
	cronShape,
	nextSlots,
	type Recurrence,
	recurrenceError,
} from "./recurrence.js";
import {
	describeRecurrence,
	dstNote,
	scheduledRunTitle,
} from "./schedule-text.js";

/** The slice of the lifecycle record a schedule needs (#983): when the host slept or PrismaLens was off. */
export type RuntimeGaps = Pick<
	RuntimeLifecycleService,
	"observe" | "gapCovering"
>;

export const LOOP_MS = 30_000;
export const SCHEDULED_PRIORITY = 5;
export const FAILURES_BEFORE_PAUSE = 3;
const MAX_SCHEDULES = 50;

export class ScheduleError extends Error {
	constructor(
		readonly code:
			| "NOT_FOUND"
			| "CONFLICT"
			| "BAD_REQUEST"
			| "PRECONDITION_FAILED",
		message: string,
	) {
		super(message);
	}
}

type Row = NonNullable<
	Awaited<ReturnType<PrismaService["schedule"]["findUnique"]>>
>;
type Tx = Prisma.TransactionClient;

/** An interval schedule has no zone; its run titles use the host's, which is the user's (local-first). */
const zoneOf = (r: Recurrence) => (r.type === "cron" ? r.timezone : undefined);

const STARTING = new Set<TickOutcome>(["started", "late_started", "run_now"]);

/** A Folder project runs only in a thread a person starts (#1020 R26). */
export const FOLDER_REFUSED =
	"A Folder project can't run on a schedule. Start git here first.";

function subjectOf(s: { repositoryId: string | null }): ScheduleSubject {
	return s.repositoryId ? "project" : "none";
}

/** A project folder that now resolves elsewhere, through a link, or cannot be read in time (#1020). */
export const FOLDER_MOVED =
	"The project's folder is not where it was saved. Review it and resume.";

/** What changed, worded for what the schedule is about; the run stays paused until a host resumes it. */
function bindingsChanged(subject: ScheduleSubject, fix: string): string {
	return subject === "project"
		? `The project's code location changed since this schedule was saved. ${fix}`
		: `What this schedule runs on changed since it was saved. ${fix}`;
}

export function parseRecurrence(json: string): Recurrence {
	const r = JSON.parse(json) as Recurrence & { anchorAt?: string | Date };
	return r.type === "interval"
		? { ...r, anchorAt: new Date(r.anchorAt as string) }
		: r;
}

function toRecurrence(input: ScheduleInput["recurrence"]): Recurrence {
	return input.type === "interval"
		? { ...input, anchorAt: new Date(input.anchorAt) }
		: input;
}

/** Recent runs a schedule counts toward its unread mark. */
const UNREAD_WINDOW = 30;

export class SchedulesService {
	private readonly logger = new Logger(SchedulesService.name);
	/** One evaluation at a time; the interval, writes and Run now all queue here (adversary OBJ-006). */
	private readonly serial = oneAtATime();

	constructor(
		private readonly prisma: PrismaService,
		private readonly dispatch: DispatchService,
		private readonly harness: HarnessService,
		private readonly gaps: RuntimeGaps,
		private readonly sessions?: SessionLifecycleService,
		private readonly cron?: Pick<CronService, "idle">,
	) {}

	/** A stop also waits for what is queued: evaluations, writes, Run now. */
	readonly lifetime = inOrder(
		atStop(() => this.serial.idle()),
		once(() => void this.kick()),
		every(
			LOOP_MS,
			() => this.kick(),
			(e) => this.logger.error("Schedule evaluation failed", e as Error),
		),
	);

	/** Queue one evaluation; resolves when it ran. */
	kick(now?: Date): Promise<void> {
		return this.serial(() => this.evaluate(now ?? clock.date())).catch(
			(error) =>
				this.logger.error("Schedule evaluation failed", error as Error),
		);
	}

	async evaluate(now: Date): Promise<void> {
		// Both loops share a beat: a cron pass writes its wake first, or its message waits for the next one.
		await this.cron?.idle();
		// Wakes share the pass: a wake missed while PrismaLens was off fires on the boot pass (#1024).
		await this.sessions
			?.process(now)
			.catch((error) =>
				this.logger.error("Wakes were not processed", error as Error),
			);
		await this.expire(now);
		await this.pauseFailing();
		const due = await this.prisma.schedule.findMany({
			where: { enabled: true, nextRunAt: { lte: now } },
		});
		for (const s of due) {
			try {
				await this.evaluateOne(s, now);
			} catch (error) {
				// Its transaction rolled back, so the slot stays due and the next pass retries it.
				this.logger.error(`Schedule ${s.id} was not evaluated`, error as Error);
			}
		}
	}

	private async evaluateOne(s: Row, now: Date): Promise<void> {
		if (!s.nextRunAt) return;
		let observed = false;
		const decision = decide(
			{
				recurrence: parseRecurrence(s.recurrence),
				nextRunAt: s.nextRunAt,
				missedPolicy: s.missedPolicy as "run_once" | "skip",
				catchUpMinutes: s.catchUpMinutes,
			},
			now,
			(at) => {
				if (!observed) this.gaps.observe(now);
				observed = true;
				return this.gaps.gapCovering(at);
			},
		);
		if (!decision) return;
		let outcome: TickOutcome = decision.outcome;
		let reason: string | null = decision.gap;
		if (STARTING.has(outcome)) {
			const ready = await this.readyOf(s);
			if (!ready.ready) {
				outcome = "skipped_agent_not_ready";
				reason = ready.reason;
			}
		}
		await this.admit(s, now, { ...decision, outcome, reason }, "tick");
	}

	/**
	 * Cursor, tick, run and job commit together or not at all (adversary OBJ-001). The cursor update
	 * is conditional on the revision read, so an edit or pause that landed first wins (OBJ-006).
	 */
	private async admit(
		s: Row,
		now: Date,
		d: Pick<Decision, "slot" | "missedCount" | "missedOverflow" | "startBy"> & {
			outcome: TickOutcome;
			reason: string | null;
			next?: Date;
		},
		mode: "tick" | "run_now",
	): Promise<ScheduleTickDto | null> {
		// Read outside the transaction: a stalled drive never holds the database (CP4 OBJ-014).
		const moved = STARTING.has(d.outcome) && (await this.folderMoved(s));
		const admitted = await this.prisma.$transaction(async (tx) => {
			if (mode === "tick") {
				const { count } = await tx.schedule.updateMany({
					where: {
						id: s.id,
						revision: s.revision,
						enabled: true,
						nextRunAt: s.nextRunAt,
					},
					data: { nextRunAt: d.next ?? null, lastEvaluatedAt: now },
				});
				if (count === 0) return null;
			} else {
				const { count } = await tx.schedule.updateMany({
					where: { id: s.id, revision: s.revision },
					data: { lastEvaluatedAt: now },
				});
				if (count === 0)
					throw new ScheduleError(
						"CONFLICT",
						"This schedule changed. Reload it and try again.",
					);
			}
			let outcome = d.outcome;
			const reason = d.reason;
			let frozen: Awaited<ReturnType<SchedulesService["freeze"]>> | null = null;
			if (STARTING.has(outcome)) {
				const live = await tx.thread.findFirst({
					where: {
						scheduleId: s.id,
						status: { in: [...LIVE_WORKFLOW_STATUSES] },
					},
					select: { id: true },
				});
				if (live) {
					if (mode === "run_now")
						throw new ScheduleError(
							"CONFLICT",
							"A run of this schedule is still going.",
						);
					outcome = "skipped_overlap";
				} else {
					frozen = await this.freeze(tx, s);
					const subject = subjectOf(s);
					if (frozen.hash !== s.bindingsHash || frozen.folder || moved) {
						if (mode === "run_now")
							throw new ScheduleError(
								"CONFLICT",
								frozen.folder
									? FOLDER_REFUSED
									: moved
										? FOLDER_MOVED
										: bindingsChanged(subject, "Save it again to confirm."),
							);
						outcome = "skipped_bindings_changed";
						frozen = null;
						await tx.schedule.updateMany({
							where: { id: s.id, revision: s.revision },
							data: {
								enabled: false,
								pausedReason: moved
									? FOLDER_MOVED
									: bindingsChanged(subject, "Review it and resume."),
							},
						});
						await tx.scheduleEvent.create({
							data: {
								scheduleId: s.id,
								action: "paused_by_prismalens",
								after: JSON.stringify({ reason: "bindings_changed" }),
							},
						});
					}
				}
			}
			const tick = await tx.scheduleTick.create({
				data: {
					scheduleId: s.id,
					scheduledFor: d.slot,
					outcome,
					reason,
					missedCount: d.missedCount,
					missedOverflow: d.missedOverflow,
					revision: s.revision,
				},
			});
			if (!frozen) return { tickId: tick.id, threadId: null };
			const threadId = await this.createRun(
				tx,
				s,
				frozen.run,
				outcome,
				d.startBy,
				{ slot: d.slot, now },
			);
			if (frozen.roots) await saveThreadRoots(tx, threadId, frozen.roots);
			await tx.scheduleTick.update({
				where: { id: tick.id },
				data: { threadId },
			});
			return { tickId: tick.id, threadId };
		});
		if (!admitted) return null;
		if (admitted.threadId) this.dispatch.startAdmitted(admitted.threadId);
		return this.tickDto(admitted.tickId);
	}

	private async createRun(
		tx: Tx,
		s: Row,
		scheduled: ScheduledRun,
		outcome: TickOutcome,
		startBy: Date | null,
		at: { slot: Date; now: Date },
	): Promise<string> {
		// None stored (its save could not read one): the run takes what a thread the person starts would.
		const accessLevel = AccessLevelSchema.safeParse(s.accessLevel).data;
		// The saved text is the first message of a chat that owes an answer (#1020).
		const run = await tx.thread.create({
			data: {
				repositoryId: s.repositoryId,
				scheduleId: s.id,
				scheduleRevision: s.revision,
				configSnapshot: JSON.stringify({
					...scheduled,
					brief: s.brief,
					harness: s.harness,
					agentInstance: s.agentInstance,
					model: s.model,
					effort: s.effort,
					fast: s.fast,
				}),
				status: "pending",
				title: scheduledRunTitle(
					s.name,
					at.slot,
					at.now,
					zoneOf(parseRecurrence(s.recurrence)),
				),
				triggerType: "scheduled",
				triggerReason:
					outcome === "run_now" ? "Run now" : `Schedule: ${s.name}`,
				harness: s.harness,
				agentInstance: s.agentInstance,
				model: s.model,
				effort: s.effort,
				fast: s.fast,
				accessLevel,
			},
			select: { id: true },
		});
		const data: OpeningJob = {
			threadId: run.id,
			origin: {
				kind: "schedule",
				id: s.id,
				name: s.name.slice(0, 200),
				link: `/schedules/${s.id}`,
			},
			scheduled,
			chat: { text: s.brief },
			startedBy: "schedule",
			...(accessLevel ? { accessLevel } : {}),
			harness: s.harness as HarnessId,
			...(s.agentInstance ? { agentInstance: s.agentInstance } : {}),
			...(s.model ? { model: s.model } : {}),
			...(s.effort ? { effort: s.effort } : {}),
			...(s.fast !== null ? { fast: s.fast } : {}),
		};
		await new PrismaJobStore(tx.job as unknown as JobDelegate).enqueue({
			threadId: run.id,
			payload: JSON.stringify(data),
			priority: SCHEDULED_PRIORITY,
			kind: SCHEDULED_KIND,
			startBy: outcome === "run_now" ? null : startBy,
		});
		return run.id;
	}

	/**
	 * What the run may read, as values it uses, and their hash (adversary OBJ-003): a project's
	 * code location (#1020), or nothing for a schedule with no code.
	 */
	private async freeze(
		db: Tx | PrismaService,
		s: Pick<Row, "id" | "repositoryId" | "revision" | "alwaysAllow">,
		saving = false,
	): Promise<{
		hash: string;
		run: ScheduledRun;
		folder: boolean;
		roots?: PickedRoot[];
	}> {
		const remembered = allowedAsks(s.alwaysAllow);
		const common = {
			scheduleId: s.id,
			revision: s.revision,
			...(remembered.length ? { alwaysAllow: remembered } : {}),
		};
		if (s.repositoryId) {
			const repo = await db.repository.findUnique({
				where: { id: s.repositoryId },
				select: {
					...ROOTS_PROJECT,
					fullName: true,
					defaultBranch: true,
					connectionId: true,
				},
			});
			if (!repo)
				throw new ScheduleError("NOT_FOUND", "That project no longer exists.");
			// Agent-facing: a legacy name may hold its address's credential (#1020).
			const name = shownFullName(repo);
			const ref = {
				sourceKind:
					repo.sourceKind === "folder" ? ("folder" as const) : ("url" as const),
				url: repo.url,
				defaultBranch: repo.defaultBranch ?? null,
				subPath: repo.subPath ?? null,
				connectionId: repo.connectionId ?? null,
				...(repo.plain ? { plain: true } : {}),
			};
			// The hash keeps the name in its old place so saved schedules match (#1526).
			const { plain, ...rest } = ref;
			const hashed = {
				...rest,
				serviceName: name,
				...(plain ? { plain } : {}),
			};
			const run = {
				...common,
				subject: "project" as const,
				repositoryId: s.repositoryId,
				projectName: name,
			};
			const roots = await this.rootsOf(db, s.id, repo, saving);
			if (roots)
				return {
					hash: createHash("sha256")
						.update(
							JSON.stringify({
								subject: "project",
								subPath: ref.subPath,
								roots: roots.map((r) => [
									r.memberId,
									r.path,
									r.destination,
									r.baseRef,
									!!r.skipped,
								]),
							}),
						)
						.digest("hex"),
					folder: false,
					run: { ...run, ...jobRepos(roots, repo) },
					roots,
				};
			return {
				hash: createHash("sha256")
					.update(JSON.stringify({ subject: "project", repos: [hashed] }))
					.digest("hex"),
				folder: repo.plain,
				run: { ...run, repos: [ref] },
			};
		}
		return {
			hash: createHash("sha256")
				.update(JSON.stringify({ subject: "none" }))
				.digest("hex"),
			folder: false,
			run: { ...common, subject: "none", repos: [] },
		};
	}

	/**
	 * The repositories the schedule opens; null when it opens the project's one, as a schedule saved
	 * before the project held several still does. A save keeps the saved ones that are still there.
	 */
	private async rootsOf(
		db: Tx | PrismaService,
		scheduleId: string,
		project: Parameters<typeof pickRoots>[0],
		saving: boolean,
	): Promise<PickedRoot[] | null> {
		const saved = scheduleId
			? await db.scheduleRoot.findMany({
					where: { scheduleId },
					orderBy: { position: "asc" },
				})
			: [];
		const usable = new Set(
			project.members.filter((m) => !m.ignored).map((m) => m.id),
		);
		const kept = saved.filter((r) => usable.has(r.memberId));
		if (!saving && !saved.length) return null;
		// Resuming or editing never swaps a selection for others; only another project starts afresh.
		if (saving && saved.length && !kept.length) {
			const now = await db.schedule.findUnique({
				where: { id: scheduleId },
				select: { repositoryId: true },
			});
			if (now?.repositoryId === project.id)
				throw new ScheduleError(
					"BAD_REQUEST",
					"None of this schedule's repositories is in its project now. Use one again on the project's page, or start a thread with the ones you want and save a new schedule.",
				);
		}
		if (!kept.length && !(saving && isGrouped(project)))
			return saving ? null : [];
		try {
			return kept.length
				? pickRoots(
						project,
						kept.map(({ memberId, baseRef }) => ({
							memberId,
							...(baseRef ? { baseRef } : {}),
						})),
						{ keepMissing: true },
					)
				: pickRoots(project);
		} catch (e) {
			if (!(e instanceof RootChoiceError)) throw e;
			if (!saving) return [];
			throw new ScheduleError(
				"BAD_REQUEST",
				e.choose
					? `This project has ${e.choose.length} repositories. Start a thread with the ones you want, then save the schedule.`
					: e.message,
			);
		}
	}

	/** Scheduled jobs no slot took in time end as host-busy, and their tick says so (adversary OBJ-009). */
	private async expire(now: Date): Promise<void> {
		const due = await new PrismaJobStore(
			this.prisma.job as unknown as JobDelegate,
		).scheduledPastDeadline(now);
		for (const job of due) {
			// Job, run and tick settle together, so no pass leaves one without the others (adversary OBJ-013).
			await this.prisma.$transaction(async (tx) => {
				const store = new PrismaJobStore(tx.job as unknown as JobDelegate);
				if (!(await store.expireScheduledJob(job.id, now))) return;
				await tx.thread.updateMany({
					where: { id: job.threadId, status: "pending" },
					data: {
						status: "cancelled",
						completedAt: now,
						error:
							"Not started: PrismaLens was busy with other runs until this run's deadline.",
					},
				});
				await tx.scheduleTick.updateMany({
					where: { threadId: job.threadId },
					data: { outcome: "expired_host_busy" },
				});
			});
		}
	}

	/** Three failed runs in a row at the current revision pause the schedule; an older revision never counts (OBJ-006). */
	private async pauseFailing(): Promise<void> {
		const enabled = await this.prisma.schedule.findMany({
			where: { enabled: true },
		});
		for (const s of enabled) {
			const ticks = await this.prisma.scheduleTick.findMany({
				where: {
					scheduleId: s.id,
					revision: s.revision,
					threadId: { not: null },
				},
				orderBy: { scheduledFor: "desc" },
				take: FAILURES_BEFORE_PAUSE + 1,
				select: { threadId: true },
			});
			const runs = await this.prisma.thread.findMany({
				where: { id: { in: ticks.map((t) => t.threadId as string) } },
				select: { id: true, status: true },
			});
			const status = new Map(runs.map((r) => [r.id, r.status]));
			let trailing = 0;
			for (const t of ticks) {
				const st = status.get(t.threadId as string);
				// A run still going says nothing yet; it neither breaks nor extends the streak (adversary OBJ-015).
				if (st === "pending" || st === "running") continue;
				if (st !== "failed") break;
				trailing++;
			}
			if (
				trailing === s.consecutiveFailures &&
				trailing < FAILURES_BEFORE_PAUSE
			)
				continue;
			const pause = trailing >= FAILURES_BEFORE_PAUSE;
			const { count } = await this.prisma.schedule.updateMany({
				where: { id: s.id, revision: s.revision, enabled: true },
				data: {
					consecutiveFailures: trailing,
					...(pause
						? {
								enabled: false,
								pausedReason: "Paused after three failed runs in a row.",
							}
						: {}),
				},
			});
			if (pause && count === 1)
				await this.prisma.scheduleEvent.create({
					data: {
						scheduleId: s.id,
						action: "paused_by_prismalens",
						after: JSON.stringify({ reason: "failures" }),
					},
				});
		}
	}

	// --- reads ---------------------------------------------------------------

	async list(): Promise<{ schedules: ScheduleDto[]; builtIns: BuiltInJob[] }> {
		const rows = await this.prisma.schedule.findMany({
			orderBy: { createdAt: "asc" },
		});
		return {
			schedules: await Promise.all(rows.map((r) => this.toDto(r))),
			builtIns: this.builtIns(),
		};
	}

	async get(id: string, cursor: string | undefined, limit: number) {
		const row = await this.prisma.schedule.findUnique({ where: { id } });
		if (!row) throw new ScheduleError("NOT_FOUND", "No such schedule.");
		const ticks = await this.prisma.scheduleTick.findMany({
			where: { scheduleId: id },
			orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
			take: limit + 1,
			...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
		});
		const page = ticks.slice(0, limit);
		return {
			schedule: await this.toDto(row),
			ticks: await Promise.all(page.map((t) => this.tickDto(t.id))).then(
				(all) => all.filter((t): t is ScheduleTickDto => t !== null),
			),
			nextCursor: ticks.length > limit ? (page.at(-1)?.id ?? null) : null,
		};
	}

	preview(recurrence: ScheduleInput["recurrence"], now = clock.date()) {
		const r = toRecurrence(recurrence);
		const error = recurrenceError(r);
		if (error)
			return { description: null, shape: null, next: [], dstNote: null, error };
		return {
			description: describeRecurrence(r),
			shape: r.type === "interval" ? ("interval" as const) : cronShape(r.expr),
			next: nextSlots(r, now, 3).map((d) => d.toISOString()),
			dstNote: dstNote(r, now),
			error: null,
		};
	}

	// --- writes (the controller refuses a device that may only view) ----------------

	create(
		asked: ScheduleInput,
		deviceId: string | null,
		now = clock.date(),
	): Promise<ScheduleDto> {
		return this.serial(async () => {
			const r = this.validRecurrence(asked);
			if ((await this.prisma.schedule.count()) >= MAX_SCHEDULES)
				throw new ScheduleError(
					"BAD_REQUEST",
					`PrismaLens keeps at most ${MAX_SCHEDULES} schedules.`,
				);
			const frozen = await this.saveable(asked, "", 1, null);
			const input = await this.withLevel(asked);
			const row = await this.prisma.$transaction(async (tx) => {
				await this.loginStill(tx, input);
				const created = await tx.schedule.create({
					data: {
						...this.columns(input),
						bindingsHash: frozen.hash,
						nextRunAt: nextSlots(r, now, 1)[0] ?? null,
					},
				});
				await saveScheduleRoots(tx, created.id, frozen.roots ?? null);
				await tx.scheduleEvent.create({
					data: {
						scheduleId: created.id,
						action: "created",
						deviceId,
						after: JSON.stringify(input),
					},
				});
				return created;
			});
			return this.toDto(row);
		});
	}

	update(
		id: string,
		revision: number,
		edited: ScheduleInput,
		deviceId: string | null,
		now = clock.date(),
		revoke?: AllowedAsk,
	) {
		return this.serial(async () => {
			const r = this.validRecurrence(edited);
			const before = await this.prisma.schedule.findUnique({ where: { id } });
			if (!before) throw new ScheduleError("NOT_FOUND", "No such schedule.");
			// An edit that omits the instance keeps the stored one while the agent stays the same (#1398).
			const asked: ScheduleInput =
				edited.agentInstance !== undefined
					? edited
					: {
							...edited,
							agentInstance:
								before.harness === edited.harness ? before.agentInstance : null,
						};
			const otherLogin =
				before.harness !== asked.harness ||
				before.agentInstance !== (asked.agentInstance ?? null);
			const changed = before.repositoryId !== asked.repositoryId || otherLogin;
			const grants = allowedAsks(before.alwaysAllow);
			const identities = grants.filter(
				(grant) =>
					changed ||
					(grant.kind === revoke?.kind && grant.identity === revoke.identity),
			);
			const kept = grants.filter((grant) => !identities.includes(grant));
			const alwaysAllow = kept.length ? JSON.stringify(kept) : null;
			const frozen = await this.saveable(
				asked,
				id,
				before.revision + 1,
				alwaysAllow,
			);
			const input = await this.withLevel(
				asked,
				otherLogin ? null : before.accessLevel,
			);
			const row = await this.prisma.$transaction(async (tx) => {
				await this.loginStill(tx, input);
				const { count } = await tx.schedule.updateMany({
					where: { id, revision, alwaysAllow: before.alwaysAllow },
					data: {
						...this.columns(input),
						alwaysAllow,
						bindingsHash: frozen.hash,
						nextRunAt: nextSlots(r, now, 1)[0] ?? null,
						revision: { increment: 1 },
						consecutiveFailures: 0,
						pausedReason: null,
					},
				});
				if (count === 0)
					throw new ScheduleError(
						"CONFLICT",
						"This schedule changed since you opened it. Reload it to see the latest.",
					);
				await saveScheduleRoots(tx, id, frozen.roots ?? null);
				await tx.scheduleEvent.create({
					data: {
						scheduleId: id,
						action: "edited",
						deviceId,
						before: JSON.stringify(this.inputOf(before)),
						after: JSON.stringify(input),
					},
				});
				return tx.schedule.findUniqueOrThrow({ where: { id } });
			});
			return {
				...(await this.toDto(row)),
				clearedGrants: { count: identities.length, identities },
			};
		});
	}

	setEnabled(
		id: string,
		enabled: boolean,
		deviceId: string | null,
		now = clock.date(),
	) {
		return this.serial(async () => {
			const s = await this.prisma.schedule.findUnique({ where: { id } });
			if (!s) throw new ScheduleError("NOT_FOUND", "No such schedule.");
			const frozen = enabled ? await this.freeze(this.prisma, s, true) : null;
			if (frozen?.folder)
				throw new ScheduleError("BAD_REQUEST", FOLDER_REFUSED);
			// Resuming saves the roots as they are now, so those are the ones that must be there.
			if (enabled && (await this.folderMoved(s, frozen?.roots ?? [])))
				throw new ScheduleError("BAD_REQUEST", FOLDER_MOVED);
			const row = await this.prisma.$transaction(async (tx) => {
				await tx.schedule.update({
					where: { id },
					data: {
						enabled,
						revision: { increment: 1 },
						consecutiveFailures: 0,
						pausedReason: null,
						// Resuming confirms the subject as it is now, and paused time is not missed (#979).
						...(frozen
							? {
									bindingsHash: frozen.hash,
									nextRunAt:
										nextSlots(parseRecurrence(s.recurrence), now, 1)[0] ?? null,
								}
							: {}),
					},
				});
				if (frozen) await saveScheduleRoots(tx, id, frozen.roots ?? null);
				await tx.scheduleEvent.create({
					data: {
						scheduleId: id,
						action: enabled ? "resumed" : "paused",
						deviceId,
					},
				});
				return tx.schedule.findUniqueOrThrow({ where: { id } });
			});
			return this.toDto(row);
		});
	}

	runNow(
		id: string,
		deviceId: string | null,
		now = clock.date(),
	): Promise<ScheduleTickDto> {
		return this.serial(async () => {
			const s = await this.prisma.schedule.findUnique({ where: { id } });
			if (!s) throw new ScheduleError("NOT_FOUND", "No such schedule.");
			const ready = await this.readyOf(s);
			if (!ready.ready)
				throw new ScheduleError("PRECONDITION_FAILED", ready.reason);
			const slot = now;
			const tick = await this.oneRunPerInstant(() =>
				this.admit(
					s,
					now,
					{
						slot,
						outcome: "run_now",
						reason: null,
						missedCount: 0,
						missedOverflow: false,
						startBy: null,
					},
					"run_now",
				),
			);
			await this.prisma.scheduleEvent.create({
				data: { scheduleId: id, action: "run_now", deviceId },
			});
			if (!tick)
				throw new ScheduleError(
					"CONFLICT",
					"This schedule changed. Reload it and try again.",
				);
			return tick;
		});
	}

	remove(id: string, deviceId: string | null) {
		return this.serial(async () => {
			const before = await this.prisma.schedule.findUnique({ where: { id } });
			if (!before) throw new ScheduleError("NOT_FOUND", "No such schedule.");
			await this.prisma.$transaction([
				this.prisma.schedule.delete({ where: { id } }),
				this.prisma.scheduleEvent.create({
					data: {
						scheduleId: id,
						action: "deleted",
						deviceId,
						before: JSON.stringify(this.inputOf(before)),
					},
				}),
			]);
			return { ok: true as const };
		});
	}

	// --- helpers -------------------------------------------------------------

	/**
	 * A project schedule on a local folder: true unless the disk still names the saved path
	 * as written (no link, junction or swap), read under the folder-read cap (CP4 OBJ-014).
	 */
	private async folderMoved(
		s: Pick<Row, "id" | "repositoryId">,
		now?: readonly Pick<PickedRoot, "path" | "memberId">[],
	): Promise<boolean> {
		if (!s.repositoryId) return false;
		const repo = await this.prisma.repository.findUnique({
			where: { id: s.repositoryId },
			select: {
				sourceKind: true,
				url: true,
				members: { select: { id: true, missingAt: true } },
			},
		});
		if (repo?.sourceKind !== "folder") return false;
		const roots =
			now ??
			(await this.prisma.scheduleRoot.findMany({
				where: { scheduleId: s.id },
				select: { path: true, memberId: true },
			}));
		// One already known to be gone is in the hash, so a schedule saved without it still runs.
		const known = new Set(
			repo.members.filter((m) => m.missingAt).map((m) => m.id),
		);
		const saved = roots.filter((r) => !known.has(r.memberId));
		try {
			for (const path of new Set([repo.url, ...saved.map((r) => r.path)])) {
				const real = await canonical(path);
				if (real === null || !sameAsDisk(resolve(path), real)) return true;
			}
			return false;
		} catch (e) {
			// A busy read says nothing about the folder: do not pause on it; the next tick retries.
			if (e instanceof CanonicalBusy) return false;
			throw e;
		}
	}

	/** One subject at most, and never a Folder project; the values a save confirms. */
	/** Read in the write transaction: a login removed since `saveable` resolved it refuses the save. */
	private async loginStill(
		tx: Prisma.TransactionClient,
		input: ScheduleInput,
	): Promise<void> {
		const gone = await missingInstance(tx, input.agentInstance);
		if (gone) throw new ScheduleError("BAD_REQUEST", gone);
	}

	private async saveable(
		input: ScheduleInput,
		id: string,
		revision: number,
		alwaysAllow: string | null,
	) {
		const notice = automaticRunNotice(input.harness);
		if (notice) throw new ScheduleError("BAD_REQUEST", notice);
		if (input.agentInstance)
			await this.harness
				.resolveInstance(input.harness, input.agentInstance)
				.catch((err: unknown) => {
					throw new ScheduleError("BAD_REQUEST", (err as Error).message);
				});
		const frozen = await this.freeze(
			this.prisma,
			{
				id,
				repositoryId: input.repositoryId,
				revision,
				alwaysAllow,
			},
			true,
		);
		if (frozen.folder) throw new ScheduleError("BAD_REQUEST", FOLDER_REFUSED);
		return frozen;
	}

	/** A second Run now at the same instant hits the tick's unique slot; it is a conflict, not a fault. */
	private async oneRunPerInstant<T>(work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if ((error as { code?: string }).code === "P2002")
				throw new ScheduleError(
					"CONFLICT",
					"This schedule just ran. Try again in a moment.",
				);
			throw error;
		}
	}

	private validRecurrence(input: ScheduleInput): Recurrence {
		const r = toRecurrence(input.recurrence);
		const error = recurrenceError(r);
		if (error) throw new ScheduleError("BAD_REQUEST", error);
		return r;
	}

	/** The bound instance's readiness; a binding to a gone instance is not ready, never Auto (#1398). */
	private async readyOf(s: {
		harness: string;
		agentInstance: string | null;
		model: string | null;
	}): Promise<Readiness> {
		try {
			const notice = automaticRunNotice(s.harness as HarnessId);
			if (notice) return { ready: false, reason: notice };
			return await this.harness.ensureReady(
				s.harness as HarnessId,
				s.model ?? undefined,
				s.agentInstance,
			);
		} catch (err) {
			if (err instanceof HarnessSettingsError)
				return { ready: false, reason: err.message };
			throw err;
		}
	}

	/**
	 * The save with its permission level settled: the one named, else the one it had, else what a
	 * thread on this login starts at now. A default that can't be read refuses the save, never guesses.
	 */
	private async withLevel(
		input: ScheduleInput,
		had: string | null = null,
	): Promise<ScheduleInput> {
		const accessLevel =
			input.accessLevel ??
			AccessLevelSchema.safeParse(had).data ??
			(await this.harness
				.levelToKeep(input.harness, input.agentInstance)
				.catch((e: unknown) => {
					if (e instanceof HarnessSettingsError) return null;
					throw e;
				}));
		if (!accessLevel)
			throw new ScheduleError("BAD_REQUEST", SCHEDULE_LEVEL_UNREAD);
		return { ...input, accessLevel };
	}

	private columns(input: ScheduleInput) {
		return {
			name: input.name,
			repositoryId: input.repositoryId,
			brief: input.brief,
			recurrence: JSON.stringify(input.recurrence),
			harness: input.harness,
			agentInstance: input.agentInstance ?? null,
			model: input.model,
			effort: input.effort,
			fast: input.fast ?? null,
			accessLevel: input.accessLevel,
			missedPolicy: input.missedPolicy,
			catchUpMinutes: input.catchUpMinutes,
		};
	}

	private inputOf(row: Row): ScheduleInput {
		return {
			name: row.name,
			repositoryId: row.repositoryId,
			brief: row.brief,
			recurrence: JSON.parse(row.recurrence),
			harness: row.harness as ScheduleInput["harness"],
			agentInstance: row.agentInstance,
			model: row.model,
			effort: row.effort,
			fast: row.fast,
			accessLevel: AccessLevelSchema.safeParse(row.accessLevel).data ?? null,
			missedPolicy: row.missedPolicy as ScheduleInput["missedPolicy"],
			catchUpMinutes: row.catchUpMinutes,
		};
	}

	private async toDto(row: Row): Promise<ScheduleDto> {
		const r = parseRecurrence(row.recurrence);
		const [repository, last, live, recent] = await Promise.all([
			row.repositoryId
				? this.prisma.repository.findUnique({
						where: { id: row.repositoryId },
						select: { sourceKind: true, url: true, fullName: true },
					})
				: null,
			this.prisma.scheduleTick.findFirst({
				where: { scheduleId: row.id },
				orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
				select: { id: true },
			}),
			this.prisma.thread.findFirst({
				where: {
					scheduleId: row.id,
					status: { in: [...LIVE_WORKFLOW_STATUSES] },
				},
				select: { id: true },
			}),
			this.prisma.scheduleTick.findMany({
				where: { scheduleId: row.id, threadId: { not: null } },
				orderBy: { decidedAt: "desc" },
				take: UNREAD_WINDOW,
				select: { threadId: true },
			}),
		]);
		const facts = await this.runFacts(
			recent.flatMap((t) => (t.threadId ? [t.threadId] : [])),
		);
		return {
			...this.inputOf(row),
			id: row.id,
			subject: subjectOf(row),
			repositoryName: repository ? shownFullName(repository) : null,
			alwaysAllow: allowedAsks(row.alwaysAllow),
			description: describeRecurrence(r),
			shape: r.type === "interval" ? "interval" : cronShape(r.expr),
			enabled: row.enabled,
			pausedReason: row.pausedReason,
			nextRunAt: row.enabled ? (row.nextRunAt?.toISOString() ?? null) : null,
			lastTick: last ? await this.tickDto(last.id) : null,
			liveRunId: live?.id ?? null,
			unreadRuns: [...facts.values()].filter((f) => f.unseen).length,
			revision: row.revision,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
		};
	}

	/** Each run thread's unread mark and its pending usage-limit wake (#1101 category 22). */
	private async runFacts(
		ids: string[],
	): Promise<
		Map<string, { unseen: boolean; limit: { resetsAt: string | null } | null }>
	> {
		const out = new Map<
			string,
			{ unseen: boolean; limit: { resetsAt: string | null } | null }
		>();
		if (!ids.length) return out;
		const [rows, wakes] = await Promise.all([
			this.prisma.thread.findMany({
				where: { id: { in: ids } },
				select: {
					id: true,
					status: true,
					awaitingApprovalAt: true,
					lastTurnOutcome: true,
					lastVisitedAt: true,
					settledAt: true,
					createdAt: true,
					startedAt: true,
					completedAt: true,
					limitResetsAt: true,
				},
			}),
			this.prisma.threadWake.findMany({
				where: {
					threadId: { in: ids },
					kind: "limit",
					state: "pending",
				},
				select: { threadId: true },
			}),
		]);
		const limited = new Set(wakes.map((w) => w.threadId));
		for (const r of rows) {
			let lastActivityAt = r.createdAt;
			for (const d of [r.startedAt, r.completedAt, r.awaitingApprovalAt])
				if (d && d > lastActivityAt) lastActivityAt = d;
			out.set(r.id, {
				unseen: isUnseen({ ...r, lastActivityAt }),
				limit: limited.has(r.id)
					? { resetsAt: r.limitResetsAt?.toISOString() ?? null }
					: null,
			});
		}
		return out;
	}

	private async tickDto(id: string): Promise<ScheduleTickDto | null> {
		const t = await this.prisma.scheduleTick.findUnique({ where: { id } });
		if (!t) return null;
		const run = t.threadId
			? await this.prisma.thread.findUnique({
					where: { id: t.threadId },
					select: {
						id: true,
						status: true,
						summary: true,
						error: true,
						startedAt: true,
						completedAt: true,
					},
				})
			: null;
		const facts = run ? (await this.runFacts([run.id])).get(run.id) : undefined;
		return {
			id: t.id,
			scheduledFor: t.scheduledFor.toISOString(),
			decidedAt: t.decidedAt.toISOString(),
			outcome: t.outcome as TickOutcome,
			reason: t.reason,
			missedCount: t.missedCount,
			missedOverflow: t.missedOverflow,
			run: run
				? {
						id: run.id,
						status: run.status as NonNullable<ScheduleTickDto["run"]>["status"],
						summary: run.summary,
						error: run.error,
						startedAt: run.startedAt?.toISOString() ?? null,
						completedAt: run.completedAt?.toISOString() ?? null,
						unseen: facts?.unseen ?? false,
						limit: facts?.limit ?? null,
					}
				: null,
		};
	}

	/** Housekeeping PrismaLens runs itself, read-only; its code stays where it lives (#925). */
	private builtIns(): BuiltInJob[] {
		return [
			{
				id: "workspace-sweep",
				name: "Remove finished run workspaces",
				description: "Your workspace settings decide what is kept",
				cadence: "When PrismaLens starts",
				lastRunAt: null,
				lastResult: null,
				ok: null,
				nextRunAt: null,
			},
		];
	}
}
