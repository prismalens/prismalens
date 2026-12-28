// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import type {
	CanonicalEvent,
	HelperPlace,
	LiveTurn,
	MessageOrigin,
	RunEndReason,
	StoppedBy,
	TurnOutcome,
	WorkflowStatus,
} from "@prismalens/wire";
import {
	AllowedAskSchema,
	CanonicalEventSchema,
	isWorkflowTerminal,
	LIVE_WORKFLOW_STATUSES,
	SUBAGENT_EVENTS_MAX,
} from "@prismalens/wire";
import type { AccessLevel } from "@prismalens/wire/config/harness";
import {
	THREAD_TITLE_LENGTH,
	type TurnInput,
	type TurnInputPart,
	TurnInputPartSchema,
} from "@prismalens/wire/schemas";
import { stopThreadScripts } from "../../agents/harness/thread-scripts.js";
import { withAsk } from "../../automation/schedules/allowed-asks.js";
import { pauseForStop } from "../../automation/wakes/stop-pause.js";
import * as clock from "../../host/clock.js";
import { deleteRunData, getAppDataDir } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import { owePush, pushOwedBy } from "../../host/push/push-outbox.js";
import {
	ResetInProgressError,
	type SettingsService,
} from "../../host/settings/settings.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { Prisma, type Thread } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import type { ThreadCommandsService } from "../commands/thread-commands.service.js";
import { turnIdOf } from "../dispatch/job-store.js";
import { recordChangesBase } from "../dispatch/thread-worktrees.js";
import { instantTitle } from "../thread-titles.js";
import { removeAttachmentFiles } from "./attachments.service.js";
import { type InternalThreadResultDto } from "./dto/index.js";
import { withPictureSizes } from "./picture-size.js";
import { runScope, sharesAdmission } from "./run-scope.js";
import { isStopEnd, markStop, stoppedByOf } from "./stopped-by.js";
import { recordLane, recordSubagent } from "./subagent-sessions.js";

export type { Thread };

/** A thread whose run ended with a message still in line: live, with no job until the line goes on. */
const BETWEEN_RUNS = { status: "pending", completedAt: null } as const;

/**
 * Prisma P2003: a write referenced a row that does not exist. On this path it
 * only ever means a row it names was deleted underneath the create.
 */
export function isForeignKeyViolation(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { code?: unknown }).code === "P2003"
	);
}

/**
 * Why a finished run cannot take a follow-up, or null when it can (#747): only
 * a run that kept no workspace. A session that cannot be loaded is handed off.
 */
export function followUpBlockedReason(
	inv: Pick<Thread, "workspace">,
): string | null {
	return inv.workspace ? null : "No workspace to continue in";
}

export type ThreadWithRelations = Thread;

/** Waits before each retry of a busy status write: three attempts in all. */
const STATUS_WRITE_BACKOFF_MS = [100, 400];

/** SQLite busy or locked, or a Prisma transaction that could not start or expired. */
function isBusyWrite(err: unknown): boolean {
	const code = (err as { code?: unknown } | null)?.code;
	const message = err instanceof Error ? err.message : String(err);
	return (
		code === "P2034" ||
		/database is locked|SQLITE_BUSY|Transaction API error/.test(message)
	);
}

export class ThreadRunsService {
	private readonly logger = new Logger(ThreadRunsService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly settingsService: SettingsService,
		private readonly commands?: ThreadCommandsService,
	) {}

	/**
	 * The scope's pending or running thread, or a new one. Check and insert share
	 * one transaction, so two clicks or a click and a trigger cannot both start a run (#637).
	 */
	async startOrGet(dto: {
		attemptId?: string;
		scheduleId?: string;
		/** A project thread's repository (#1020). */
		repositoryId?: string;
		/** A no-subject helper's empty page (#1020). */
		helperPlace?: HelperPlace;
		triggerType?: string;
		triggerReason?: string;
		/** A run is a thread (#673); set at create, never scanned for later. */
		title?: string | null;
		titleLength?: number;
		accessLevel?: AccessLevel | null;
		/** Runs in the create's transaction; a throw leaves no run behind (#1020). */
		onCreate?: (tx: Prisma.TransactionClient, id: string) => Promise<void>;
	}): Promise<{ thread: Thread; created: boolean }> {
		// Every start respects the reset guard (#662).
		if (this.settingsService.isResetting()) throw new ResetInProgressError();

		// Read before the write, compared after: a reset that starts and
		// finishes while the create is in flight is invisible to a check made
		// afterwards, but it moves this token.
		const generation = this.settingsService.resetGeneration();

		let result: { thread: Thread; created: boolean };
		try {
			result = await this.prisma.$transaction(async (tx) => {
				if (dto.attemptId) {
					const existing = await tx.thread.findUnique({
						where: { id: dto.attemptId },
					});
					if (existing) return { thread: existing, created: false };
				}
				const running = sharesAdmission(dto)
					? await tx.thread.findFirst({
							where: {
								...runScope(dto),
								status: { in: [...LIVE_WORKFLOW_STATUSES] },
							},
							orderBy: { createdAt: "desc" },
						})
					: null;
				if (running) return { thread: running, created: false };
				const thread = await tx.thread.create({
					data: {
						...(dto.attemptId ? { id: dto.attemptId } : {}),
						...(dto.scheduleId ? { scheduleId: dto.scheduleId } : {}),
						...(dto.repositoryId ? { repositoryId: dto.repositoryId } : {}),
						...(dto.helperPlace ? { helperPlace: dto.helperPlace } : {}),
						status: "pending",
						...(dto.triggerType ? { triggerType: dto.triggerType } : {}),
						...(dto.triggerReason ? { triggerReason: dto.triggerReason } : {}),
						liveTurn: "answer",
						// One line from the first sentence; a small model may rename it later (#1101).
						...(dto.title
							? {
									title:
										instantTitle(
											dto.title,
											dto.titleLength ?? THREAD_TITLE_LENGTH.default,
										) || null,
								}
							: {}),
						...(dto.accessLevel ? { accessLevel: dto.accessLevel } : {}),
					},
				});
				await dto.onCreate?.(tx, thread.id);
				if (dto.onCreate && this.settingsService.resetSince(generation))
					throw new ResetInProgressError();
				return { thread, created: true };
			});
		} catch (error) {
			// A stale row ID and a reset racing this insert both cause P2003.
			// Only a reset since the start of this request warrants a retry (#662).
			if (
				isForeignKeyViolation(error) &&
				this.settingsService.resetSince(generation)
			) {
				throw new ResetInProgressError();
			}
			throw error;
		}
		if (!result.created) return result;
		this.logger.info(`Created thread ${result.thread.id}`);
		return result;
	}

	/** By id with its relations; null for a thread of a removed project, which findFirst hides. */
	async findById(id: string): Promise<ThreadWithRelations | null> {
		return this.prisma.thread.findFirst({ where: { id } });
	}

	/** Keeps the branch a repository's changes are measured from; null is the automatic one. */
	setChangesBase(
		id: string,
		repo: string,
		branch: string | null,
	): Promise<void> {
		return recordChangesBase(this.prisma, id, repo, branch);
	}

	/**
	 * Find all threads
	 */
	async findAll(options?: {
		status?: string;
		limit?: number;
		offset?: number;
	}): Promise<{ data: ThreadWithRelations[]; total: number }> {
		const where = {
			...(options?.status && { status: options.status }),
		};

		const [data, total] = await Promise.all([
			this.prisma.thread.findMany({
				where,
				orderBy: { createdAt: "desc" },
				take: options?.limit,
				skip: options?.offset,
			}),
			this.prisma.thread.count({ where }),
		]);

		return { data, total };
	}

	/**
	 * Apply a status write with the cancelled-is-sticky rule (CANCEL slice): a user's terminal "cancelled" is never overwritten by a late or
	 * retried worker write, and once Stop was asked for a run can only end
	 * cancelled (#673 w59). The guards ride in the UPDATE's WHERE so check-and-write
	 * is one statement; a blocked (or missing-row) write returns null.
	 */
	/**
	 * A status write that never reads as a skip when it threw: a busy or expired write retries,
	 * then logs and rethrows. Only a guarded write that matched no row returns null (#1334).
	 */
	private async writeStatus(
		id: string,
		status: string,
		updateData: Record<string, unknown>,
	): Promise<Thread | null> {
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.applyStatusUpdate(id, status, updateData);
			} catch (err) {
				const backoff = STATUS_WRITE_BACKOFF_MS[attempt - 1];
				if (backoff !== undefined && isBusyWrite(err)) {
					await clock.sleep(backoff);
					continue;
				}
				this.logger.error(
					`Status write "${status}" for thread ${id} failed: ${err instanceof Error ? err.message : String(err)}`,
				);
				throw err;
			}
		}
	}

	private async applyStatusUpdate(
		id: string,
		status: string,
		updateData: Record<string, unknown>,
	): Promise<Thread | null> {
		const ending = isWorkflowTerminal(status);
		const write = {
			where: {
				id,
				// A Stop only ends a live row: a stale one never relabels a finished run (#804 OBJ-025).
				...(status === "cancelled"
					? { status: { in: [...LIVE_WORKFLOW_STATUSES] } }
					: { NOT: { status: "cancelled" } }),
				...(ending && status !== "cancelled" ? { stopRequestedAt: null } : {}),
			},
			data: ending
				? { ...updateData, liveTurn: null, stopRequestedAt: null }
				: updateData,
		};
		// A failure owes one push, written with the failure or not at all; a repeated write owes none (#859).
		const { count } =
			status === "failed"
				? await this.prisma.$transaction(async (tx) => {
						const alreadyFailed = await tx.thread.count({
							where: { id, status: "failed" },
						});
						const written = await tx.thread.updateMany(write);
						if (written.count > 0 && alreadyFailed === 0)
							await owePush(tx, { kind: "run_failed", threadId: id });
						return written;
					})
				: await this.prisma.thread.updateMany(write);
		if (count === 0) {
			this.logger.warn(
				`Status write "${status}" for thread ${id} skipped (missing, cancelled, or stop asked for)`,
			);
			return null;
		}
		return this.prisma.thread.findUnique({ where: { id } });
	}

	/**
	 * Update thread status
	 */
	async updateStatus(id: string, status: string): Promise<Thread | null> {
		const updateData: Record<string, unknown> = {
			status,
			updatedAt: clock.date(),
		};

		if (status === "running") {
			updateData.startedAt = clock.date();
		}

		if (isWorkflowTerminal(status)) {
			updateData.completedAt = clock.date();
		}

		return await this.writeStatus(id, status, updateData);
	}

	async updateStatusInternal(
		id: string,
		status: string,
		startedAt?: Date,
		error?: string,
		harnessThreadId?: string,
		facts?: {
			harness?: string;
			agentInstance?: string | null;
			model?: string;
			effort?: string;
			fast?: boolean;
			acpSessionId?: string;
			workspace?: string;
			agentMode?: string;
			accessLevel?: AccessLevel;
			/** A follow-up `continue` ending: how its message ended (#673 w59). */
			lastTurnOutcome?: TurnOutcome;
			endReason?: RunEndReason;
			/** When it ended, for an end written later than that. */
			completedAt?: Date;
		},
	): Promise<Thread | null> {
		const updateData: Record<string, unknown> = {
			status,
			updatedAt: clock.date(),
		};

		if (status === "running" && startedAt) {
			updateData.startedAt = startedAt;
		} else if (status === "running") {
			updateData.startedAt = clock.date();
		}

		if (isWorkflowTerminal(status)) {
			updateData.completedAt = facts?.completedAt ?? clock.date();
		}

		if (error) {
			updateData.error = error;
		}

		if (harnessThreadId) {
			updateData.harnessThreadId = harnessThreadId;
		}
		if (facts?.harness) {
			updateData.harness = facts.harness;
			updateData.agentInstance = facts.agentInstance ?? null;
		}
		if (facts?.model) updateData.model = facts.model;
		if (facts?.effort) updateData.effort = facts.effort;
		if (facts?.fast !== undefined) updateData.fast = facts.fast;
		if (facts?.acpSessionId) updateData.acpSessionId = facts.acpSessionId;
		if (facts?.workspace) updateData.workspace = facts.workspace;
		if (facts?.agentMode) updateData.agentMode = facts.agentMode;
		if (facts?.accessLevel) updateData.accessLevel = facts.accessLevel;
		if (facts?.lastTurnOutcome)
			updateData.lastTurnOutcome = facts.lastTurnOutcome;
		updateData.endReason =
			status === "failed" ? (facts?.endReason ?? null) : null;

		return await this.writeStatus(id, status, updateData);
	}

	/**
	 * Record that a running run was asked to stop (#743), and by whom: null is the user. The first
	 * one asked for names who stopped it.
	 */
	async markStopRequested(
		id: string,
		by: StoppedBy | null = null,
		/** Only while the thread's job is still this turn's. */
		turn?: string,
	): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			if (turn !== undefined) {
				const job = await tx.job.findUnique({
					where: { threadId: id },
					select: { payload: true },
				});
				if (turnIdOf(job?.payload ?? "", id) !== turn) return;
			}
			await markStop(tx, id, by);
		});
	}

	/** Who stops a turn no agent has: written before its end, which no run is there to write. */
	async noteStopper(id: string, by: StoppedBy | null): Promise<void> {
		await this.prisma.thread.updateMany({
			where: { id, status: { in: [...LIVE_WORKFLOW_STATUSES] } },
			data: { stoppedBy: by && JSON.stringify(by) },
		});
	}

	/**
	 * Names who stopped the thread before a turn that never ran. Written before that turn's end:
	 * a stop asked for since then is newer and keeps its own name.
	 */
	async putBackStopper(
		id: string,
		stoppedBy: string | null | undefined,
		db: {
			thread: {
				updateMany(a: Prisma.ThreadUpdateManyArgs): PromiseLike<unknown>;
			};
		} = this.prisma,
	): Promise<void> {
		if (!stoppedBy) return;
		await db.thread.updateMany({
			where: {
				id,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
				stopRequestedAt: null,
				stoppedBy: null,
			},
			data: { stoppedBy },
		});
	}

	/** The end of a stopped turn, naming the app or thread that stopped it; any other event as it is. */
	async signed(id: string, event: CanonicalEvent): Promise<CanonicalEvent> {
		if (event.kind !== "error" || !isStopEnd(event.message)) return event;
		const row = await this.prisma.thread.findUnique({
			where: { id },
			select: { stoppedBy: true },
		});
		const stoppedBy = stoppedByOf(row?.stoppedBy);
		return stoppedBy ? { ...event, stoppedBy } : event;
	}

	/** `Run #N` as the sidebar counts it: every thread in its scope, oldest first. */
	async runNumber(
		inv: Pick<Thread, "scheduleId" | "createdAt"> & {
			id?: string;
		},
	): Promise<number> {
		return this.prisma.thread.count({
			where: { ...runScope(inv), createdAt: { lte: inv.createdAt } },
		});
	}

	/**
	 * Write what a live row owes when its job was queued before the column
	 * existed (#673 w59, OBJ-021). Never overwrites an admission's own write.
	 */
	async initLiveTurn(id: string, turn: LiveTurn): Promise<void> {
		await this.prisma.thread.updateMany({
			where: {
				id,
				liveTurn: null,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
			},
			data: { liveTurn: turn },
		});
	}

	/**
	 * The end of a follow-up that is not a `continue` (#673 w59, DESIGN §3.3):
	 * standing, `lastTurnOutcome` and the live columns in one statement, and
	 * only on a live row. A non-stop end is refused once Stop was asked for.
	 */
	async settleFollowUp(
		id: string,
		end: {
			status: WorkflowStatus;
			completedAt: Date | null;
			error: string | null;
			lastTurnOutcome: TurnOutcome;
			stoppedBy?: string | null;
		},
		opts: { stopped: boolean },
	): Promise<boolean> {
		const { stoppedBy, ...standing } = end;
		const count = await this.prisma.$transaction(async (tx) => {
			if (end.lastTurnOutcome !== "stopped")
				await this.putBackStopper(id, stoppedBy, tx);
			const goesOn =
				end.status === "completed" &&
				end.lastTurnOutcome === "answered" &&
				(await this.lineGoesOn(tx, id));
			const { count } = await tx.thread.updateMany({
				where: {
					id,
					status: { in: [...LIVE_WORKFLOW_STATUSES] },
					...(opts.stopped ? {} : { stopRequestedAt: null }),
				},
				data: {
					...standing,
					...(goesOn ? BETWEEN_RUNS : {}),
					liveTurn: null,
					stopRequestedAt: null,
					updatedAt: clock.date(),
				},
			});
			return count;
		});
		if (count === 0)
			this.logger.warn(
				`Follow-up end "${end.lastTurnOutcome}" for thread ${id} skipped (not live, or stop asked for)`,
			);
		return count === 1;
	}

	/**
	 * Whether the thread's line has a message that may go now. Asked in the write that ends a run: the
	 * thread then stays live, so nobody is told it finished before its next message ran.
	 */
	lineGoesOn: (tx: Prisma.TransactionClient, id: string) => Promise<boolean> =
		async () => false;

	async cancelPending(id: string): Promise<Thread | null> {
		return this.updateStatus(id, "cancelled");
	}

	async writeResultWithRelations(
		id: string,
		dto: InternalThreadResultDto,
	): Promise<ThreadWithRelations | null> {
		try {
			// One statement checks and writes (#673 w59): only a live row takes it,
			// and a stop asked for wins.
			const applied = await this.prisma.$transaction(async (tx) => {
				const goesOn =
					dto.status === "completed" && (await this.lineGoesOn(tx, id));
				// 1. Update thread with results
				const { count } = await tx.thread.updateMany({
					where: {
						id,
						status: { in: [...LIVE_WORKFLOW_STATUSES] },
						stopRequestedAt: null,
					},
					data: {
						summary: dto.summary,
						error: dto.error,
						status: dto.status,
						completedAt: clock.date(),
						...(goesOn ? BETWEEN_RUNS : {}),
						updatedAt: clock.date(),
						liveTurn: null,
						stopRequestedAt: null,
						...(dto.lastTurnOutcome
							? { lastTurnOutcome: dto.lastTurnOutcome }
							: {}),
					},
				});
				if (count === 0) return false;
				if (dto.status === "failed")
					await owePush(tx, { kind: "run_failed", threadId: id });

				return true;
			});
			if (!applied) {
				this.logger.warn(
					`Result write for thread ${id} skipped (row not live, or stop asked for)`,
				);
				return null;
			}

			return this.findById(id);
		} catch (error) {
			this.logger.error(`Failed to write result for thread ${id}`, error);
			return null;
		}
	}

	/** Committed-row pings per thread: a resumable stream reads the rows past what it sent (#1101 cat 12). */
	private readonly commits = new EventEmitter();

	/** Hear that a thread's record grew (`commit`) or was replaced for a rerun (`reset`). */
	onCommit(
		threadId: string,
		fn: (what: "commit" | "reset") => void,
	): () => void {
		this.commits.on(threadId, fn);
		return () => this.commits.off(threadId, fn);
	}

	/** Tell a thread's streams its record changed; writers outside appendEvents call it after commit. */
	notifyCommit(threadId: string, what: "commit" | "reset" = "commit"): void {
		this.commits.emit(threadId, what);
	}

	/** Called with each batch's newly stored events, after they are stored; a failure is only logged. */
	private readonly appended: Array<
		(threadId: string, events: CanonicalEvent[]) => Promise<void>
	> = [];

	/** Read what a run's agent wrote as it is stored, e.g. a PR URL or a plan (#1024). */
	onEventsAppended(
		fn: (threadId: string, events: CanonicalEvent[]) => Promise<void>,
	): void {
		this.appended.push(fn);
	}

	/**
	 * Append a batch of canonical events to the durable record
	 * (`store.append`). Idempotent: each row is keyed on
	 * `(threadId, branchId, seq)`, so a duplicate from a batch retry is a
	 * no-op (P2002 swallowed), not an error.
	 *
	 * Insert strategy — SQLite's `createMany` has no `skipDuplicates` (the generated
	 * client omits it), so a per-row insert that swallows the unique violation is
	 * the idempotency path. Batches are small (≤25).
	 *
	 * @returns how many rows were newly inserted vs skipped as duplicates.
	 */
	async appendEvents(
		threadId: string,
		events: CanonicalEvent[],
	): Promise<{ inserted: number; duplicates: number }> {
		const stored: CanonicalEvent[] = [];
		let inserted = 0;
		let duplicates = 0;
		try {
			await this.insertEach(threadId, events, stored, (n) => {
				inserted += n.inserted;
				duplicates += n.duplicates;
			});
		} finally {
			// Rows committed before a throw still reach the streams, the idle clock and the
			// listeners: a retry sees them as duplicates and would never deliver them (#1176).
			if (inserted > 0) {
				this.notifyCommit(threadId);
				// Stored, not derived, so a resume can read the thread's idle time cheaply (#1024).
				await this.prisma.thread
					.updateMany({
						where: { id: threadId },
						data: { lastActivityAt: clock.date() },
					})
					.catch(() => undefined);
			}
			if (stored.length)
				for (const fn of this.appended)
					await fn(threadId, stored).catch((e: unknown) =>
						this.logger.warn(
							`Reading stored events of ${threadId} failed: ${e instanceof Error ? e.message : String(e)}`,
						),
					);
		}
		return { inserted, duplicates };
	}

	private async insertEach(
		threadId: string,
		events: CanonicalEvent[],
		stored: CanonicalEvent[],
		count: (n: { inserted: number; duplicates: number }) => void,
	): Promise<void> {
		for (const raw of events) {
			const event = await this.signed(threadId, raw);
			const { branchId } = event;
			const data = {
				threadId,
				seq: event.seq,
				branchId,
				// Stored as JSON text (sqlite String / pg JSONB) and re-parsed on
				// read.
				event: JSON.stringify(event),
			};
			const owed = pushOwedBy(threadId, event);
			try {
				if (owed)
					await this.prisma.$transaction(async (tx) => {
						await owePush(tx, owed);
						await tx.threadEvent.create({ data });
					});
				else await this.prisma.threadEvent.create({ data });
				count({ inserted: 1, duplicates: 0 });
				stored.push(event);
			} catch (error) {
				if (
					!(
						error instanceof Prisma.PrismaClientKnownRequestError &&
						error.code === "P2002"
					)
				)
					throw error;
				count({ inserted: 0, duplicates: 1 });
			}
			// Also on a duplicate: the store retries a batch whose projection write failed (#1176).
			if (event.kind === "subagent")
				await recordSubagent(this.prisma, threadId, event);
			else await recordLane(this.prisma, threadId, event);
		}
	}

	/** A Stop: the thread's jobs, wakes and PR subscriptions wait for Resume; its commands end. */
	async pauseForStop(id: string): Promise<void> {
		await pauseForStop(this.prisma, id);
		// Ending a tree of processes can take seconds; the stop does not wait on it.
		void this.commands
			?.stop([id])
			.catch((e) => this.logger.warn(`Could not end the commands of ${id}`, e));
	}

	/** Every parked PR delivery of the thread goes out again, with its same id (#1179 D21). */
	async releaseParkedPrDeliveries(id: string): Promise<number> {
		const { count } = await this.prisma.prDelivery.updateMany({
			where: { threadId: id, state: "parked" },
			data: { state: "queued", resends: 0, retryAt: null, parkedAt: null },
		});
		return count;
	}

	/**
	 * A person's message through the composer: it releases parked PR deliveries and stamps
	 * the 7-silent-days clock. Only the send handler calls it; tree and ask messages never do (OBJ-028).
	 */
	async personSpoke(id: string): Promise<void> {
		await this.releaseParkedPrDeliveries(id);
		await this.prisma.thread.updateMany({
			where: { id },
			data: { lastPersonMessageAt: clock.date() },
		});
	}

	/** One sub-agent's own stored steps, for a pane whose window lacks them (#1176 D16). */
	async subagentEvents(
		threadId: string,
		sessionId: string,
	): Promise<{ events: CanonicalEvent[]; capped: boolean }> {
		const rows = await this.prisma.threadEvent.findMany({
			where: {
				foldedBy: null,
				threadId,
				event: { contains: JSON.stringify(sessionId) },
			},
			orderBy: { seq: "asc" },
			select: { event: true },
		});
		const events: CanonicalEvent[] = [];
		for (const r of rows) {
			const parsed = CanonicalEventSchema.safeParse(
				safeParseJsonObject(r.event),
			);
			if (!parsed.success) continue;
			const e = parsed.data;
			if (!("path" in e) || !e.path.includes(sessionId)) continue;
			if (events.length >= SUBAGENT_EVENTS_MAX) return { events, capped: true };
			events.push(e);
		}
		return { events, capped: false };
	}

	/** What a sub-agent returned to the agent that called it, and whether any of its text was not kept. */
	async subagentReturn(
		threadId: string,
		sessionId: string,
	): Promise<{ result: string | null; cut: boolean }> {
		const rows = await this.prisma.threadEvent.findMany({
			where: {
				foldedBy: null,
				threadId,
				event: { contains: JSON.stringify(sessionId) },
				OR: [
					{ event: { contains: '"kind":"tool_result"' } },
					{ event: { contains: '"textCapped":true' } },
				],
			},
			orderBy: { seq: "asc" },
			select: { event: true },
		});
		let result: string | null = null;
		let cut = false;
		for (const r of rows) {
			const e = CanonicalEventSchema.safeParse(
				safeParseJsonObject(r.event),
			).data;
			if (e?.kind === "subagent" && e.sessionId === sessionId && e.textCapped)
				cut = true;
			if (e?.kind !== "tool_result" || e.result.toolCallId !== sessionId)
				continue;
			result = e.result.preview.trim() || null;
			if (e.result.cut) cut = true;
		}
		return { result, cut };
	}

	/** One sub-agent the run's agent started, as its events last left it (#1025). */
	subagent(threadId: string, sessionId: string) {
		return this.prisma.subagentSession.findUnique({
			where: { threadId_sessionId: { threadId, sessionId } },
		});
	}

	/** The highest stored event `seq`, -1 when none; a follow-up numbers after it (#747). */
	async lastEventSeq(threadId: string): Promise<number> {
		const { _max } = await this.prisma.threadEvent.aggregate({
			where: { threadId },
			_max: { seq: true },
		});
		return _max.seq ?? -1;
	}

	/**
	 * Delete the durable canonical event record for a thread.
	 *
	 * Called by the run at the START of a RERUN (attempt 2+ — a retry, or the rerun a
	 * reclaimed claim produces): each attempt's events are keyed on
	 * `(threadId, branchId, seq)`, so a rerun's rows collide
	 * with the failed attempt's and get swallowed as duplicates (P2002) — leaving the
	 * durable record showing the FAILED attempt's events for a run that later completed.
	 * Clearing first gives each attempt a fresh record. Idempotent (deleteMany of zero
	 * rows is a no-op).
	 *
	 * @returns how many rows were deleted.
	 */
	async clearEvents(threadId: string): Promise<number> {
		// A new generation in the same transaction: a reader holding the old attempt's keys reopens (#1101).
		const [{ count }] = await this.prisma.$transaction([
			this.prisma.threadEvent.deleteMany({ where: { threadId } }),
			this.prisma.turnInput.deleteMany({ where: { threadId } }),
			// Keys restart at the reset, so a kept citation would name whatever the rerun writes there (#1195).
			this.prisma.messageCitation.deleteMany({
				where: { sourceThreadId: threadId },
			}),
			this.prisma.thread.updateMany({
				where: { id: threadId },
				data: { eventGeneration: { increment: 1 }, eventsLost: 0 },
			}),
		]);
		this.notifyCommit(threadId, "reset");
		if (count > 0) {
			this.logger.info(
				`Cleared ${count} durable event(s) for thread ${threadId} (retry)`,
			);
		}
		return count;
	}

	/** What one prompt sent the agent, redacted by the engine (#1166). */
	async recordTurnInput(threadId: string, input: TurnInput): Promise<void> {
		await this.prisma.turnInput.create({
			data: {
				id: input.id,
				threadId,
				seq: input.seq,
				attempt: input.attempt,
				chars: input.chars,
				parts: JSON.stringify(input.parts),
			},
		});
	}

	/** One stored prompt body; null when none was recorded. */
	async turnInput(
		threadId: string,
		inputId: string,
	): Promise<TurnInput | null> {
		const row = await this.prisma.turnInput.findFirst({
			where: { id: inputId, threadId },
		});
		if (!row) return null;
		const parts = TurnInputPartSchema.array().safeParse(JSON.parse(row.parts));
		return {
			id: row.id,
			seq: row.seq,
			attempt: row.attempt,
			chars: row.chars,
			parts: parts.success ? (parts.data as TurnInputPart[]) : [],
		};
	}

	/** Events a run could not store; the window and the stream report the record incomplete. */
	async recordLostEvents(threadId: string, count: number): Promise<void> {
		await this.prisma.thread.updateMany({
			where: { id: threadId },
			data: { eventsLost: { increment: count } },
		});
		this.notifyCommit(threadId);
	}

	/**
	 * "Always allow" on a scheduled run's ask (#1020 R33): its schedule's next runs allow the
	 * same kind and title. The ask is read from the run's own events, never from the request.
	 */
	async rememberAsk(
		threadId: string,
		askId: string,
	): Promise<"remembered" | "unknown" | "stale"> {
		const run = await this.prisma.thread.findUnique({
			where: { id: threadId },
			select: { scheduleId: true, scheduleRevision: true },
		});
		const scheduleId = run?.scheduleId;
		if (!scheduleId) return "unknown";
		const ask = (await this.allEvents(threadId)).find(
			(e) => e.kind === "permission_ask" && e.askId === askId,
		);
		// No identity: nothing stable names the operation, so it is never remembered.
		if (ask?.kind !== "permission_ask" || !ask.identity) return "unknown";
		const parsed = AllowedAskSchema.safeParse({
			kind: ask.toolKind?.slice(0, 64) ?? null,
			identity: ask.identity,
		});
		if (!parsed.success) return "unknown";
		const remembered = parsed.data;
		return this.prisma.$transaction(async (tx) => {
			const s = await tx.schedule.findUnique({
				where: { id: scheduleId },
				select: { alwaysAllow: true, revision: true },
			});
			if (!s || s.revision !== run.scheduleRevision) return "stale" as const;
			await tx.schedule.update({
				where: { id: scheduleId },
				data: { alwaysAllow: withAsk(s.alwaysAllow, remembered) },
			});
			return "remembered" as const;
		});
	}

	/** Every stored event of a run, in order; with `kinds`, only those are loaded, and with `naming`, only those that hold one of these texts. */
	async allEvents(
		threadId: string,
		kinds?: readonly CanonicalEvent["kind"][],
		naming?: readonly string[],
	): Promise<CanonicalEvent[]> {
		const all: CanonicalEvent[] = [];
		let cursor: number | undefined;
		do {
			const page = await this.getEvents(threadId, cursor, 1000, kinds, naming);
			all.push(...page.events);
			cursor = page.nextCursor ?? undefined;
		} while (cursor !== undefined);
		return all;
	}

	async getEvents(
		threadId: string,
		cursor: number | undefined,
		limit: number,
		kinds?: readonly CanonicalEvent["kind"][],
		naming?: readonly string[],
	): Promise<{ events: CanonicalEvent[]; nextCursor: number | null }> {
		const holding = (texts: readonly string[]) => ({
			OR: texts.map((contains) => ({ event: { contains } })),
		});
		const ofKind = {
			AND: [
				...(kinds ? [holding(kinds.map((k) => `"kind":"${k}"`))] : []),
				...(naming ? [holding(naming)] : []),
			],
		};
		const rows = await this.prisma.threadEvent.findMany({
			where: {
				foldedBy: null,
				threadId,
				...ofKind,
				...(cursor !== undefined ? { seq: { gt: cursor } } : {}),
			},
			orderBy: [{ seq: "asc" }, { branchId: "asc" }],
			// One extra row detects whether the page's final seq group is complete.
			take: limit + 1,
		});

		let page = rows;
		let nextCursor: number | null = null;
		if (rows.length > limit) {
			const overflowSeq = rows[limit]?.seq;
			page = rows.filter((row) => row.seq !== overflowSeq);
			if (page.length === 0) {
				// The whole fetch is one seq group wider than the limit: return the
				// entire group rather than looping forever on the same cursor.
				page = await this.prisma.threadEvent.findMany({
					where: {
						foldedBy: null,
						threadId,
						seq: overflowSeq,
						...ofKind,
					},
					orderBy: [{ branchId: "asc" }],
				});
			}
			nextCursor = page[page.length - 1]?.seq ?? null;
		}

		const events: CanonicalEvent[] = [];
		for (const row of page) {
			const obj = safeParseJsonObject(row.event);
			const parsed = obj ? CanonicalEventSchema.safeParse(obj) : null;
			if (parsed?.success) {
				// The text match also finds a kind nested in a tool call's arguments.
				if (!kinds || kinds.includes(parsed.data.kind))
					events.push(await withPictureSizes(parsed.data));
			} else {
				this.logger.warn(
					`Dropped corrupt durable event row ${row.id} for thread ${threadId}`,
				);
			}
		}

		return { events, nextCursor };
	}

	/**
	 * Count threads
	 */
	async count(options?: { status?: string }): Promise<number> {
		return this.prisma.thread.count({
			where: {
				...(options?.status && { status: options.status }),
			},
		});
	}

	/**
	 * Delete a thread
	 */
	async delete(id: string): Promise<boolean> {
		try {
			stopThreadScripts([id]);
			const files = await this.prisma.attachment.findMany({
				where: { threadId: id },
				select: { id: true },
			});
			// These have no FK to the thread and hold its words, files or host text (#1185).
			await this.prisma.$transaction(async (tx) => {
				await tx.prDelivery.deleteMany({ where: { threadId: id } });
				await tx.job.deleteMany({ where: { threadId: id } });
				await tx.toolAsk.deleteMany({ where: { threadId: id } });
				await tx.composerDraft.deleteMany({
					where: { scope: `thread:${id}` },
				});
				await tx.attachment.deleteMany({ where: { threadId: id } });
				await tx.pushOutbox.deleteMany({ where: { threadId: id } });
				await leaveChain(tx, id);
				// An agent's schedules go with its thread; a person's stay, with nothing waiting.
				await tx.cronJob.deleteMany({
					where: { threadId: id, createdBy: { not: "user" } },
				});
				await tx.cronJob.updateMany({
					where: { threadId: id },
					data: { pendingSince: null },
				});
				await tx.thread.delete({ where: { id } });
			});
			removeAttachmentFiles(files.map((f) => f.id));
		} catch (error) {
			this.logger.warn(`Could not delete thread ${id}: ${error}`);
			return false;
		}
		await deleteRunData(getAppDataDir(), id).catch((error) =>
			this.logger.warn(
				`Could not remove files for deleted thread ${id}: ${error}`,
			),
		);
		return true;
	}
}

/**
 * The threads a deleted one started stay, so each starts its own chain. Raw SQL, since
 * Prisma would move `updatedAt`, which orders the list (#1020).
 */
async function leaveChain(
	tx: Prisma.TransactionClient,
	id: string,
): Promise<void> {
	await tx.$executeRaw`
		WITH RECURSIVE chain(id, top) AS (
			SELECT "id", "id" FROM "threads"
			WHERE "rootId" = ${id} AND "id" <> ${id}
				AND ("parentId" IS NULL OR "parentId" = ${id})
			UNION ALL
			SELECT t."id", c.top FROM "threads" t JOIN chain c ON t."parentId" = c.id
			WHERE t."rootId" = ${id}
		)
		UPDATE "threads"
		SET "rootId" = (SELECT top FROM chain WHERE chain.id = "threads"."id")
		WHERE "id" IN (SELECT id FROM chain)`;
	// An approval still waiting grants its allowance to the chain it names.
	await tx.$executeRaw`
		UPDATE "pending_actions"
		SET "rootId" = (SELECT t."rootId" FROM "threads" t WHERE t."id" = "callerId")
		WHERE "rootId" = ${id} AND "callerId" <> ${id}`;
}
