// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
	Inject,
	Injectable,
	Logger,
	type OnApplicationBootstrap,
	type OnModuleDestroy,
	Optional,
} from "@nestjs/common";
import {
	AccessLevelSchema,
	type AllowedAsk,
	type CanonicalEvent,
	isWorkflowLive,
	LIVE_WORKFLOW_STATUSES,
	type Schedule as ScheduleDto,
	type ScheduledRun,
	type ScheduleInput,
	type ScheduleMessagePage,
	type ScheduleSubject,
	type ScheduleTick as ScheduleTickDto,
	type ThreadSchedule,
	type TickOutcome,
} from "@prismalens/wire";
import {
	automaticRunNotice,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { missingInstance } from "../../agents/harness/agent-instance.service.js";
import { HarnessService } from "../../agents/harness/harness.service.js";
import { RuntimeLifecycleService } from "../../bootstrap/lifecycle/runtime-lifecycle.service.js";
import * as clock from "../../host/clock.js";
import { shownFullName } from "../../projects/repositories/serialize-repository.js";
import { Removed } from "../../shared/utils/removed.js";
import type { Prisma } from "../../store/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { DispatchService } from "../../threads/dispatch/dispatch.service.js";
import {
	CanonicalBusy,
	canonical,
	FOLDER_BUSY,
	FOLDER_TX,
	folderBusy,
	sameAsDisk,
} from "../../threads/dispatch/folder-lock.js";
import {
	type JobDelegate,
	PrismaJobStore,
	SCHEDULED_KIND,
} from "../../threads/dispatch/job-store.js";
import { type OpeningJob } from "../../threads/dispatch/message-origin.js";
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
import {
	ATTACHED,
	type CronChanges,
	CronService,
	cronView,
	timesText,
} from "../cron/cron.service.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { allowedAsks } from "./allowed-asks.js";
import { type Decision, decide } from "./decide.js";
import { type HistoryQuery, historyPage } from "./history-page.js";
import {
	cronShape,
	nextSlots,
	type Recurrence,
	recurrenceError,
	toRecurrence,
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
/** Due schedules read at once; the rest wait in the database for the next page. */
const DUE_PAGE = 100;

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
type ThreadReads = Pick<PrismaService, "thread" | "threadEvent" | "job">;

/** A deleted schedule with the rows its delete cascades to. */
type Deleted = {
	row: Row;
	ticks: Prisma.ScheduleTickCreateManyInput[];
	roots: Prisma.ScheduleRootCreateManyInput[];
};

/** A thread's schedule with what its row in the list shows of the thread. */
const THREAD_JOB = {
	thread: {
		select: {
			title: true,
			deleteAt: true,
			repositoryId: true,
			repository: { select: { sourceKind: true, url: true, fullName: true } },
		},
	},
} satisfies Prisma.CronJobInclude;

type ThreadJob = Prisma.CronJobGetPayload<{ include: typeof THREAD_JOB }>;

function threadScheduleOf({ thread: own, ...job }: ThreadJob): ThreadSchedule {
	const thread = own && !own.deleteAt ? own : null;
	return {
		job: cronView(job),
		description: timesText(job),
		threadId: thread ? job.threadId : null,
		title: thread?.title ?? null,
		repositoryId: thread?.repositoryId ?? null,
		repositoryName: thread?.repository
			? shownFullName(thread.repository)
			: null,
		fault: thread ? null : { kind: "thread_gone" },
	};
}

const accessOf = (s: Row) => AccessLevelSchema.safeParse(s.accessLevel).data;

/** Only a cron schedule has a zone; the others' run titles use the host's, which is the user's (local-first). */
const zoneOf = (r: Recurrence) => (r.type === "cron" ? r.timezone : undefined);

const STARTING = new Set<TickOutcome>(["started", "late_started", "run_now"]);

function subjectOf(s: { repositoryId: string | null }): ScheduleSubject {
	return s.repositoryId ? "project" : "none";
}

/** A project folder that now resolves elsewhere, through a link (#1020). */
export const FOLDER_MOVED =
	"The project's folder is not where it was saved. Save the schedule again to confirm.";

export const FOLDER_MISSING =
	"The project's folder is not there, so nothing was sent.";

/** A saved folder on disk: as saved, not there, or resolving somewhere else. */
type FolderState = "here" | "missing" | "moved";
type FolderRead = (path: string) => Promise<FolderState>;

/** Read under the folder-read cap (CP4 OBJ-014); `missing` covers a read that fails or times out. */
const readFolder: FolderRead = async (path) => {
	try {
		const real = await canonical(path);
		if (real === null) return "missing";
		return sameAsDisk(resolve(path), real) ? "here" : "moved";
	} catch (e) {
		// A busy read says nothing about the folder.
		if (e instanceof CanonicalBusy) return "here";
		throw e;
	}
};

/** One read of each folder, however many schedules share it. */
function readOnce(): FolderRead {
	const reads = new Map<string, Promise<FolderState>>();
	return (path) => {
		const read = reads.get(path) ?? readFolder(path);
		reads.set(path, read);
		return read;
	};
}

/** What changed, worded for what the schedule is about; it stays off until it is saved again or switched on. */
function bindingsChanged(subject: ScheduleSubject): string {
	return subject === "project"
		? "The project's code location changed since this schedule was saved. Save it again to confirm."
		: "What this schedule runs on changed since it was saved. Save it again to confirm.";
}

export const parseRecurrence = (json: string): Recurrence =>
	toRecurrence(JSON.parse(json) as ScheduleInput["recurrence"]);

const shapeOf = (r: Recurrence) =>
	r.type === "cron" ? cronShape(r.expr) : r.type;

@Injectable()
export class SchedulesService
	implements OnApplicationBootstrap, OnModuleDestroy
{
	private readonly logger = new Logger(SchedulesService.name);
	private timer: NodeJS.Timeout | null = null;
	/** One evaluation at a time; the interval, writes and Run now all queue here (adversary OBJ-006). */
	private chain: Promise<unknown> = Promise.resolve();
	private readonly removed = new Removed<Deleted>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly dispatch: DispatchService,
		private readonly harness: HarnessService,
		@Optional()
		@Inject(RuntimeLifecycleService)
		private readonly gaps?: RuntimeGaps,
		@Optional()
		private readonly sessions?: SessionLifecycleService,
		@Optional()
		private readonly cron?: CronService,
	) {}

	onApplicationBootstrap(): void {
		this.timer = clock.setInterval(() => void this.kick(), LOOP_MS);
		this.timer.unref();
		void this.kick();
	}

	/** The database closes after this, so an evaluation in flight ends first. */
	async onModuleDestroy(): Promise<void> {
		if (this.timer) clock.clearInterval(this.timer);
		await this.chain;
	}

	/** Queue one evaluation; resolves when it ran. */
	kick(now?: Date): Promise<void> {
		const run = this.chain.then(() => this.evaluate(now ?? clock.date()));
		this.chain = run.catch((error) =>
			this.logger.error("Schedule evaluation failed", error as Error),
		);
		return this.chain.then(() => undefined);
	}

	private serial<T>(work: () => Promise<T>): Promise<T> {
		const run = this.chain.then(work);
		this.chain = run.catch(() => undefined);
		return run;
	}

	async evaluate(now: Date): Promise<void> {
		// Wakes share the pass: a wake missed while PrismaLens was off fires on the boot pass (#1024).
		await this.sessions
			?.process(now)
			.catch((error) =>
				this.logger.error("Wakes were not processed", error as Error),
			);
		// Paged by due time then id: a schedule left due (busy folder, failed write) is not read twice.
		let after: Prisma.ScheduleWhereInput = {};
		for (;;) {
			const due = await this.prisma.schedule.findMany({
				where: { enabled: true, nextRunAt: { lte: now }, ...after },
				orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
				take: DUE_PAGE,
			});
			for (const s of due) {
				try {
					await this.evaluateOne(s, now);
				} catch (error) {
					// Its transaction rolled back, so the slot stays due and the next pass retries it.
					this.logger.error(
						`Schedule ${s.id} was not evaluated`,
						error as Error,
					);
				}
			}
			const last = due.at(-1);
			if (due.length < DUE_PAGE || !last?.nextRunAt) return;
			after = {
				OR: [
					{ nextRunAt: { gt: last.nextRunAt } },
					{ nextRunAt: last.nextRunAt, id: { gt: last.id } },
				],
			};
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
				if (!observed) this.gaps?.observe(now);
				observed = true;
				return this.gaps?.gapCovering(at) ?? null;
			},
		);
		if (!decision) return;
		let outcome: TickOutcome = decision.outcome;
		let reason: string | null = decision.gap;
		if (STARTING.has(outcome)) {
			const notice = automaticRunNotice(s.harness as HarnessId);
			if (notice) {
				outcome = "skipped_agent_not_ready";
				reason = notice;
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
		d: Pick<Decision, "slot" | "missedCount" | "missedOverflow"> & {
			outcome: TickOutcome;
			reason: string | null;
			next?: Date | null;
		},
		mode: "tick" | "run_now",
	): Promise<ScheduleTickDto | null> {
		// Read outside the transaction: a stalled drive never holds the database (CP4 OBJ-014).
		const folder = STARTING.has(d.outcome) ? await this.folderState(s) : "here";
		const admitted = await this.prisma.$transaction(async (tx) => {
			let outcome = d.outcome;
			let frozen: Awaited<ReturnType<SchedulesService["freeze"]>> | null = null;
			let changed = false;
			let again: string | null = null;
			if (STARTING.has(outcome)) {
				const last = await this.lastThread(tx, s);
				if (last?.owes === "work" && mode === "run_now")
					throw new ScheduleError(
						"CONFLICT",
						"A run of this schedule is still going.",
					);
				if (last && mode === "tick") {
					if (last.owes === "send") again = last.id;
					else outcome = "skipped_overlap";
				}
				// A folder that is not there never pauses: the time is skipped, and the next one looks again.
				if (STARTING.has(outcome) && folder === "missing") {
					if (mode === "run_now")
						throw new ScheduleError("CONFLICT", FOLDER_MISSING);
					outcome = "skipped_folder_missing";
				}
				if (STARTING.has(outcome)) {
					frozen = await this.freeze(tx, s);
					changed = frozen.hash !== s.bindingsHash || folder === "moved";
					if (changed && mode === "run_now")
						throw new ScheduleError(
							"CONFLICT",
							folder === "moved"
								? FOLDER_MOVED
								: bindingsChanged(subjectOf(s)),
						);
					// Another thread works in the folder: the time stays due, and a later pass takes it.
					if (
						!changed &&
						frozen.folder &&
						s.repositoryId &&
						(await folderBusy(tx, s.repositoryId))
					) {
						if (mode === "run_now")
							throw new ScheduleError("CONFLICT", FOLDER_BUSY);
						return null;
					}
				}
			}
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
			if (changed) {
				outcome = "skipped_bindings_changed";
				frozen = null;
				await tx.schedule.updateMany({
					where: { id: s.id, revision: s.revision },
					data: {
						enabled: false,
						pausedReason:
							folder === "moved"
								? FOLDER_MOVED
								: bindingsChanged(subjectOf(s)),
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
			const tick = await tx.scheduleTick.create({
				data: {
					scheduleId: s.id,
					scheduledFor: d.slot,
					outcome,
					reason: d.reason,
					missedCount: d.missedCount,
					missedOverflow: d.missedOverflow,
					revision: s.revision,
				},
			});
			if (!frozen) return { tickId: tick.id, threadId: null };
			const threadId =
				again ??
				(await this.createThread(tx, s, frozen.run, outcome, {
					slot: d.slot,
					now,
				}));
			if (again) await this.reopen(tx, again);
			await this.enqueue(tx, s, frozen.run, threadId);
			if (frozen.roots) await saveThreadRoots(tx, threadId, frozen.roots);
			await tx.scheduleTick.update({
				where: { id: tick.id },
				data: { threadId },
			});
			return { tickId: tick.id, threadId };
		}, FOLDER_TX);
		if (!admitted) return null;
		if (admitted.threadId) this.dispatch.startAdmitted(admitted.threadId);
		return this.tickDto(admitted.tickId);
	}

	/**
	 * What the schedule's newest thread still owes, so no second message is sent: its `work`, an
	 * `answer`, or the `send` itself when no prompt ever went out, which runs again in that thread.
	 * Settling or deleting it, or a changed schedule for an unsent one, lets a new thread start.
	 */
	private async lastThread(
		tx: ThreadReads,
		s: Pick<Row, "id" | "revision">,
	): Promise<{
		id: string;
		title: string | null;
		failed: boolean;
		owes: "work" | "answer" | "send";
	} | null> {
		const last = await tx.thread.findFirst({
			where: { scheduleId: s.id, deleteAt: null },
			orderBy: { createdAt: "desc" },
			select: {
				id: true,
				title: true,
				status: true,
				settledAt: true,
				endReason: true,
				scheduleRevision: true,
			},
		});
		if (!last) return null;
		const { id, title } = last;
		if (isWorkflowLive(last.status))
			return { id, title, failed: false, owes: "work" };
		if (last.status !== "failed" || last.settledAt) return null;
		// A limit's own retry sends it.
		const limited = last.endReason === "limited";
		if (limited || (await this.reached(tx, id)))
			return { id, title, failed: !limited, owes: "answer" };
		// Between two tries of the agent's start the thread reads failed, and its job still waits.
		const trying = await tx.job.findFirst({
			where: {
				threadId: last.id,
				status: { in: ["pending", "running"] },
			},
			select: { id: true },
		});
		if (trying) return { id, title, failed: false, owes: "work" };
		return last.scheduleRevision === s.revision
			? { id, title, failed: true, owes: "send" }
			: null;
	}

	/** Whether an agent may have got a message of this thread, or a person wrote in it since. */
	private async reached(tx: ThreadReads, threadId: string): Promise<boolean> {
		const rows = await tx.threadEvent.findMany({
			where: {
				threadId: threadId,
				OR: [
					{ event: { contains: '"kind":"turn_input"' } },
					{ event: { contains: '"kind":"operator_message"' } },
				],
			},
			select: { event: true },
		});
		return rows.some(({ event }) => {
			const e = JSON.parse(event) as CanonicalEvent;
			return (
				e.kind === "turn_input" ||
				(e.kind === "operator_message" &&
					!!(e.delivered || e.followUp || e.messageId))
			);
		});
	}

	/** A failed thread whose message never went out, made ready to run it. */
	private async reopen(tx: Tx, id: string): Promise<void> {
		await tx.thread.update({
			where: { id, status: "failed" },
			data: {
				status: "pending",
				error: null,
				endReason: null,
				completedAt: null,
				cutTurnId: null,
				cutCause: null,
				cutLogin: null,
			},
		});
		// Its repositories are picked anew, as for a new thread.
		await tx.threadRoot.deleteMany({ where: { threadId: id } });
	}

	private async createThread(
		tx: Tx,
		s: Row,
		scheduled: ScheduledRun,
		outcome: TickOutcome,
		at: { slot: Date; now: Date },
	): Promise<string> {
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
				accessLevel: accessOf(s),
			},
			select: { id: true },
		});
		return run.id;
	}

	private async enqueue(
		tx: Tx,
		s: Row,
		scheduled: ScheduledRun,
		threadId: string,
	): Promise<void> {
		const data: OpeningJob = {
			threadId,
			origin: {
				kind: "schedule",
				id: s.id,
				name: s.name.slice(0, 200),
				link: `/schedules/${s.id}`,
			},
			scheduled,
			chat: { text: s.brief },
			startedBy: "schedule",
			accessLevel: accessOf(s),
			harness: s.harness as HarnessId,
			...(s.agentInstance ? { agentInstance: s.agentInstance } : {}),
			...(s.model ? { model: s.model } : {}),
			...(s.effort ? { effort: s.effort } : {}),
			...(s.fast !== null ? { fast: s.fast } : {}),
		};
		await new PrismaJobStore(tx.job as unknown as JobDelegate).enqueue({
			threadId: threadId,
			payload: JSON.stringify(data),
			priority: SCHEDULED_PRIORITY,
			kind: SCHEDULED_KIND,
		});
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

	// --- reads ---------------------------------------------------------------

	async list(): Promise<{
		schedules: ScheduleDto[];
		inThreads: ThreadSchedule[];
	}> {
		const [rows, inThreads] = await Promise.all([
			this.prisma.schedule.findMany({ orderBy: { createdAt: "asc" } }),
			this.inThreads(),
		]);
		const read = readOnce();
		return {
			schedules: await Promise.all(rows.map((r) => this.toDto(r, read))),
			inThreads,
		};
	}

	/** Every thread's own schedules. With its thread gone, only a person's is left to show. */
	private async inThreads(): Promise<ThreadSchedule[]> {
		return (await this.threadJobs()).map(threadScheduleOf);
	}

	private threadJobs(id?: string): Promise<ThreadJob[]> {
		return this.prisma.cronJob.findMany({
			where: {
				...(id ? { id } : {}),
				OR: [
					ATTACHED,
					{
						createdBy: "user",
						OR: [
							{ threadId: null },
							{ thread: { is: { deleteAt: { not: null } } } },
						],
					},
				],
			},
			orderBy: { createdAt: "asc" },
			include: THREAD_JOB,
		});
	}

	private async threadJob(id: string): Promise<ThreadJob> {
		const [job] = await this.threadJobs(id);
		if (!job) throw new ScheduleError("NOT_FOUND", "That schedule is gone.");
		return job;
	}

	private get cronJobs(): CronService {
		if (!this.cron) throw new Error("Cron is not wired.");
		return this.cron;
	}

	async moveThreadSchedule(
		jobId: string,
		threadId: string,
	): Promise<ThreadSchedule> {
		const job = await this.threadJob(jobId);
		if (job.thread && !job.thread.deleteAt)
			throw new ScheduleError("CONFLICT", "Its thread is still there.");
		await this.cronJobs.move(job, threadId);
		return threadScheduleOf(await this.threadJob(jobId));
	}

	async updateThreadSchedule(
		jobId: string,
		changes: CronChanges,
	): Promise<ThreadSchedule> {
		const { thread, threadId } = await this.threadJob(jobId);
		if (threadId && thread && !thread.deleteAt)
			await this.cronJobs.update({ ...changes, id: threadId, jobId });
		else await this.cronJobs.updateDetached(jobId, changes);
		return threadScheduleOf(await this.threadJob(jobId));
	}

	async removeThreadSchedule(jobId: string): Promise<{ removed: boolean }> {
		await this.cronJobs.removeDetached(await this.threadJob(jobId));
		return { removed: true };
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

	/** The threads it started that still exist, newest first. */
	async messages(
		id: string,
		query: HistoryQuery,
	): Promise<ScheduleMessagePage> {
		if (!(await this.prisma.schedule.count({ where: { id } })))
			throw new ScheduleError("NOT_FOUND", "No such schedule.");
		const rows = await this.prisma.thread.findMany({
			where: { scheduleId: id, deleteAt: null },
			select: { id: true, createdAt: true },
		});
		const { page, nextCursor, older } = historyPage(
			rows.map((r) => ({ id: r.id, at: r.createdAt })),
			query,
		);
		const titles = new Map(
			(
				await this.prisma.thread.findMany({
					where: { id: { in: page.map((r) => r.id) } },
					select: { id: true, title: true },
				})
			).map((r) => [r.id, r.title]),
		);
		return {
			messages: page.map((r) => ({
				threadId: r.id,
				title: titles.get(r.id) ?? null,
				key: null,
				at: r.at.toISOString(),
				reply: null,
			})),
			nextCursor,
			older,
		};
	}

	preview(recurrence: ScheduleInput["recurrence"], now = clock.date()) {
		const r = toRecurrence(recurrence);
		const error = recurrenceError(r);
		if (error)
			return { description: null, shape: null, next: [], dstNote: null, error };
		return {
			description: describeRecurrence(r),
			shape: shapeOf(r),
			next: nextSlots(r, now, 3).map((d) => d.toISOString()),
			dstNote: dstNote(r, now),
			error: null,
		};
	}

	// --- writes (the controller lets only the host reach these) ----------------

	create(
		input: ScheduleInput,
		deviceId: string | null,
		now = clock.date(),
	): Promise<ScheduleDto> {
		return this.serial(async () => {
			const r = this.validRecurrence(input);
			const frozen = await this.saveable(input, "", 1, null);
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
			const input: ScheduleInput =
				edited.agentInstance !== undefined
					? edited
					: {
							...edited,
							agentInstance:
								before.harness === edited.harness ? before.agentInstance : null,
						};
			const changed =
				before.repositoryId !== input.repositoryId ||
				before.harness !== input.harness ||
				before.agentInstance !== (input.agentInstance ?? null);
			const grants = allowedAsks(before.alwaysAllow);
			const identities = grants.filter(
				(grant) =>
					changed ||
					(grant.kind === revoke?.kind && grant.identity === revoke.identity),
			);
			const kept = grants.filter((grant) => !identities.includes(grant));
			const alwaysAllow = kept.length ? JSON.stringify(kept) : null;
			const frozen = await this.saveable(
				input,
				id,
				before.revision + 1,
				alwaysAllow,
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
						pausedReason: null,
						// PrismaLens switched it off, not a person: the save that mends it brings it back.
						...(before.pausedReason ? { enabled: true } : {}),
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
			// Resuming saves the roots as they are now, so those are the ones that must be there.
			if (enabled) {
				const folder = await this.folderState(s, frozen?.roots ?? []);
				if (folder !== "here")
					throw new ScheduleError(
						"BAD_REQUEST",
						folder === "moved" ? FOLDER_MOVED : FOLDER_MISSING,
					);
			}
			const row = await this.prisma.$transaction(async (tx) => {
				await tx.schedule.update({
					where: { id },
					data: {
						enabled,
						revision: { increment: 1 },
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
			const notice = automaticRunNotice(s.harness as HarnessId);
			if (notice) throw new ScheduleError("PRECONDITION_FAILED", notice);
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
			const [ticks, roots] = await Promise.all([
				this.prisma.scheduleTick.findMany({ where: { scheduleId: id } }),
				this.prisma.scheduleRoot.findMany({ where: { scheduleId: id } }),
			]);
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
			const undo = this.removed.keep({ row: before, ticks, roots });
			return { ok: true as const, undo };
		});
	}

	/** The rows as they were, so a time that passed meanwhile is decided as any missed one. */
	restore(undo: string, deviceId: string | null): Promise<ScheduleDto> {
		return this.removed.restore(undo, ({ row, ticks, roots }) =>
			this.serial(async () => {
				const created = await this.prisma.$transaction(async (tx) => {
					if (row.repositoryId) {
						const project = await tx.repository.findUnique({
							where: { id: row.repositoryId },
							select: { removedAt: true },
						});
						if (!project || project.removedAt)
							throw new ScheduleError(
								"NOT_FOUND",
								"That project no longer exists.",
							);
					}
					await this.loginStill(tx, row);
					const schedule = await tx.schedule.create({ data: row });
					await tx.scheduleRoot.createMany({ data: roots });
					await tx.scheduleTick.createMany({ data: ticks });
					await tx.scheduleEvent.create({
						data: { scheduleId: row.id, action: "restored", deviceId },
					});
					return schedule;
				});
				return this.toDto(created);
			}),
		);
	}

	// --- helpers -------------------------------------------------------------

	/**
	 * A project schedule's folders: `here` while the disk names each saved path as written (no
	 * link, junction or swap). One that resolves elsewhere outranks one that is missing.
	 */
	private async folderState(
		s: Pick<Row, "id" | "repositoryId">,
		now?: readonly Pick<PickedRoot, "path" | "memberId">[],
		read: FolderRead = readFolder,
	): Promise<FolderState> {
		if (!s.repositoryId) return "here";
		const repo = await this.prisma.repository.findUnique({
			where: { id: s.repositoryId },
			select: {
				sourceKind: true,
				url: true,
				members: { select: { id: true, missingAt: true } },
			},
		});
		if (repo?.sourceKind !== "folder") return "here";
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
		let state: FolderState = "here";
		for (const path of new Set([repo.url, ...saved.map((r) => r.path)])) {
			const found = await read(path);
			if (found === "moved") return found;
			if (found === "missing") state = found;
		}
		return state;
	}

	/** Read in the write transaction: a login removed since `saveable` resolved it refuses the save. */
	private async loginStill(
		tx: Prisma.TransactionClient,
		input: Pick<ScheduleInput, "agentInstance">,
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

	private async toDto(
		row: Row,
		read: FolderRead = readFolder,
	): Promise<ScheduleDto> {
		const r = parseRecurrence(row.recurrence);
		const [repository, last, live, newest, folder] = await Promise.all([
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
			row.enabled ? this.lastThread(this.prisma, row) : null,
			this.folderState(row, undefined, read),
		]);
		return {
			...this.inputOf(row),
			id: row.id,
			subject: subjectOf(row),
			repositoryName: repository ? shownFullName(repository) : null,
			alwaysAllow: allowedAsks(row.alwaysAllow),
			description: describeRecurrence(r),
			shape: shapeOf(r),
			enabled: row.enabled,
			pausedReason: row.pausedReason,
			fault: folder === "missing" ? { kind: "folder_missing" } : null,
			nextRunAt: row.enabled ? (row.nextRunAt?.toISOString() ?? null) : null,
			lastTick: last ? await this.tickDto(last.id) : null,
			liveRunId: live?.id ?? null,
			waitsFor:
				newest && newest.owes !== "send"
					? {
							threadId: newest.id,
							title: newest.title,
							failed: newest.failed,
						}
					: null,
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
}
