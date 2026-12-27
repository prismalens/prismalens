// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import * as clock from "../../core/clock.js";

/**
 * JobStore — the durable claim record behind the in-process dispatch loop
 * (one API process, no worker, no reclaim). A `Job` row is claimed
 * exclusively via a conditional UPDATE guarded on `status = 'pending'`; only
 * one caller ever writes it, since dispatch runs inside this one process.
 *
 * An API restart abandons any `running` row — nothing reclaims or reruns it.
 * `DispatchService.onModuleInit` calls {@link JobStore.failRunning} before the
 * loop starts, so an interrupted run is marked failed, never silently retried.
 */

export type JobStatus =
	"pending" | "running" | "succeeded" | "failed" | "cancelled";

/** The job columns every dispatch-side view of a row shares. */
export interface JobFields {
	id: string;
	kind: string;
	threadId: string;
	/** JSON-encoded job payload. */
	payload: string;
	priority: number;
	attempts: number;
}

export interface ClaimedJob extends JobFields {
	/** This claim alone: one row serves every run of its thread, so its id can't tell them apart. */
	claim: string;
}

export interface JobRecord extends JobFields {
	status: JobStatus;
	claimedBy: string | null;
	claimedAt: Date | null;
	finishedAt: Date | null;
	lastError: string | null;
	runAt: Date;
	createdAt: Date;
}

export interface EnqueueJobInput {
	threadId: string;
	payload: string;
	/** 1 (critical) … 5 (scheduled). Ordering only — this is not a fairness key. */
	priority: number;
	kind?: string;
	/** A scheduled attempt not claimed by then is expired; every other admission clears it (#979). */
	startBy?: Date | null;
	/** Not claimed before this. */
	runAt?: Date;
}

/** A schedule's job: it alone may expire unclaimed, at its `startBy` (#979). */
export const SCHEDULED_KIND = "scheduled";
/** Rows read past `limit` per page of a claim. */
const CLAIM_PAGE = 50;

export interface JobStore {
	/** Insert a claimable job. Returns the row id. */
	enqueue(input: EnqueueJobInput): Promise<string>;

	/**
	 * Atomically take ownership of up to `limit` claimable jobs for `owner`.
	 * Only jobs whose guard still matched at write time are returned, so two
	 * concurrent callers can never receive the same job.
	 */
	claim(
		owner: string,
		limit: number,
		now?: Date,
		/** False skips a job (its agent is at its cap) and the claim looks further down the queue. */
		admit?: (job: JobFields) => boolean | Promise<boolean>,
	): Promise<ClaimedJob[]>;

	/**
	 * Mark a claimed job terminal. Returns whether the write landed — false when
	 * the claim no longer holds the row (cancelled, or a later run has it).
	 */
	complete(
		job: Pick<ClaimedJob, "id" | "claim">,
		status: Extract<JobStatus, "succeeded" | "failed" | "cancelled">,
		error?: string,
	): Promise<boolean>;

	/** Hand a claim back unstarted, as it was before `claim`; false when it moved on (#981 OBJ-017). */
	release(job: Pick<ClaimedJob, "id" | "claim">): Promise<boolean>;

	/** Whether the claim still has its row: a stop takes it from a run that hasn't started. */
	holds(job: Pick<ClaimedJob, "id" | "claim">): Promise<boolean>;

	/** Look a job up by the thread it belongs to. */
	findByThread(threadId: string): Promise<JobRecord | null>;

	/**
	 * Cancel a job that has not been claimed yet. Returns false when it is already
	 * running (a claimer won the race) or gone — the caller then falls back to
	 * requesting cancellation of the live run. With `turn`, only that turn's job.
	 */
	cancelIfPending(threadId: string, turn?: string): Promise<boolean>;

	/**
	 * Cancel a job whose row still says `running` but whose holder is provably gone —
	 * the cancel publish found zero receivers across every grace retry, so no live run
	 * will ever write the terminal state. Returns whether a running row was cancelled.
	 * With `turn`, only that turn's job.
	 */
	cancelOrphanedRun(threadId: string, turn?: string): Promise<boolean>;

	/**
	 * Fail every `running` row with `reason`, for the boot-time sweep after an
	 * API restart abandoned whatever was mid-flight. Returns the thread
	 * ids of every row it failed, so the caller can fail those threads too.
	 */
	failRunning(reason: string): Promise<string[]>;

	/** Pending scheduled jobs whose deadline passed. */
	scheduledPastDeadline(
		now?: Date,
	): Promise<Array<{ id: string; threadId: string }>>;

	/** Cancel one such job; false when it was claimed, re-armed or is no longer past its deadline. */
	expireScheduledJob(jobId: string, now?: Date): Promise<boolean>;

	/** Cancel pending scheduled jobs whose deadline passed; returns their thread ids. */
	expireScheduled(now?: Date): Promise<string[]>;
}

/** The Prisma delegate surface this store needs. Structural, so tests can fake it. */
export interface JobDelegate {
	create(args: unknown): Promise<{ id: string }>;
	findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
	findUnique(args: unknown): Promise<Record<string, unknown> | null>;
	updateMany(args: unknown): Promise<{ count: number }>;
}

const CLAIMABLE_SELECT = {
	id: true,
	kind: true,
	threadId: true,
	payload: true,
	priority: true,
	attempts: true,
	startBy: true,
} as const;

function toJobFields(row: Record<string, unknown>): JobFields {
	return {
		id: String(row.id),
		kind: String(row.kind),
		threadId: String(row.threadId),
		payload: String(row.payload),
		priority: Number(row.priority),
		attempts: Number(row.attempts),
	};
}

function toJobRecord(row: Record<string, unknown>): JobRecord {
	return {
		...toJobFields(row),
		status: row.status as JobStatus,
		claimedBy: (row.claimedBy as string | null) ?? null,
		claimedAt: (row.claimedAt as Date | null) ?? null,
		finishedAt: (row.finishedAt as Date | null) ?? null,
		lastError: (row.lastError as string | null) ?? null,
		runAt: row.runAt as Date,
		createdAt: row.createdAt as Date,
	};
}

export class FollowUpRefused extends Error {}

export const STILL_FINISHING =
	"The previous run is still finishing. Try again.";

/** How long a follow-up waits for the job of a run that just ended to finish; Windows CI needed more than 5 s (#937). */
const FINISHING_WAIT_MS = 30_000;

export class PrismaJobStore implements JobStore {
	constructor(private readonly jobs: JobDelegate) {}

	async waitForFinish(threadId: string): Promise<void> {
		for (let waited = 0; waited < FINISHING_WAIT_MS; waited += 100) {
			const live = await this.jobs.findUnique({
				where: { threadId },
				select: { status: true },
			});
			if (live?.status !== "running") return;
			await clock.sleep(100);
		}
	}

	async enqueue(input: EnqueueJobInput): Promise<string> {
		const payload = withTurn(input.payload);
		const { threadId } = input;
		const before = await this.jobs.findUnique({
			where: { threadId },
			select: { payload: true, root: true },
		});
		// An automatic retry goes on with what the run was at; any other start is a message of its own.
		const again =
			!!before &&
			turnIdOf(String(before.payload), threadId) ===
				turnIdOf(payload, threadId);
		const root = again ? ((before.root as string | null) ?? null) : null;
		const { count } = await this.jobs.updateMany({
			where: {
				threadId: input.threadId,
				status: { in: ["succeeded", "failed", "cancelled"] },
			},
			data: {
				kind: input.kind ?? "thread-run",
				payload,
				root,
				priority: input.priority,
				startBy: input.startBy ?? null,
				status: "pending",
				attempts: 0,
				runAt: input.runAt ?? clock.date(),
				claimedBy: null,
				claimedAt: null,
				heartbeatAt: null,
				finishedAt: null,
				lastError: null,
			},
		});
		const row = await this.jobs.findUnique({
			where: { threadId: input.threadId },
			select: { id: true },
		});
		if (row) {
			if (count === 1) return String(row.id);
			throw new FollowUpRefused(STILL_FINISHING);
		}
		const created = await this.jobs.create({
			data: {
				kind: input.kind ?? "thread-run",
				threadId: input.threadId,
				payload,
				priority: input.priority,
				startBy: input.startBy ?? null,
				status: "pending",
				runAt: input.runAt ?? clock.date(),
			},
			select: { id: true },
		});
		return created.id;
	}

	async claim(
		owner: string,
		limit: number,
		now: Date = clock.date(),
		admit: (job: JobFields) => boolean | Promise<boolean> = () => true,
	): Promise<ClaimedJob[]> {
		if (limit <= 0) return [];

		// Read candidates, then race for each one. The read is advisory — the write's
		// `status: "pending"` guard is what makes the claim exclusive, so a stale
		// candidate list costs a wasted UPDATE, never a double-claim.
		// Paged, so a long queue of one capped agent never hides the jobs behind it.
		const candidates: Record<string, unknown>[] = [];
		const page = limit + CLAIM_PAGE;
		for (let skip = 0; candidates.length < limit; skip += page) {
			const rows = await this.jobs.findMany({
				where: { status: "pending", runAt: { lte: now } },
				orderBy: [{ priority: "asc" }, { runAt: "asc" }, { createdAt: "asc" }],
				skip,
				take: page,
				select: CLAIMABLE_SELECT,
			});
			for (const row of rows) {
				if (candidates.length >= limit) break;
				const startBy = row.startBy as Date | null | undefined;
				if (startBy && startBy.getTime() < now.getTime()) continue;
				if (!(await admit(toJobFields(row)))) continue;
				candidates.push(row);
			}
			if (rows.length < page) break;
		}

		const claimed: ClaimedJob[] = [];
		for (const row of candidates) {
			const job = toJobFields(row);
			const claim = `${owner}#${randomUUID()}`;
			// The payload holds its turn's id: a row queued again since the read is left for the next pass.
			const { count } = await this.jobs.updateMany({
				where: {
					id: job.id,
					status: "pending",
					payload: job.payload,
					runAt: { lte: now },
				},
				data: {
					status: "running",
					claimedBy: claim,
					claimedAt: now,
					attempts: { increment: 1 },
				},
			});
			// count === 0 ⇒ another claimer got there first. Not an error.
			if (count === 1)
				claimed.push({ ...job, attempts: job.attempts + 1, claim });
		}
		return claimed;
	}

	async holds(job: Pick<ClaimedJob, "id" | "claim">): Promise<boolean> {
		const row = await this.jobs.findUnique({
			where: { id: job.id },
			select: { status: true, claimedBy: true },
		});
		return row?.status === "running" && row.claimedBy === job.claim;
	}

	async release(job: Pick<ClaimedJob, "id" | "claim">): Promise<boolean> {
		const { count } = await this.jobs.updateMany({
			where: { id: job.id, status: "running", claimedBy: job.claim },
			data: {
				status: "pending",
				claimedBy: null,
				claimedAt: null,
				attempts: { decrement: 1 },
			},
		});
		return count === 1;
	}

	async complete(
		job: Pick<ClaimedJob, "id" | "claim">,
		status: Extract<JobStatus, "succeeded" | "failed" | "cancelled">,
		error?: string,
	): Promise<boolean> {
		const { count } = await this.jobs.updateMany({
			where: { id: job.id, status: "running", claimedBy: job.claim },
			data: {
				status,
				claimedBy: null,
				finishedAt: clock.date(),
				...(error !== undefined ? { lastError: error } : {}),
			},
		});
		return count === 1;
	}

	async findByThread(threadId: string): Promise<JobRecord | null> {
		const row = await this.jobs.findUnique({ where: { threadId } });
		return row ? toJobRecord(row) : null;
	}

	/** The guard for one turn's job; null when another turn has the row. */
	private async ofTurn(
		threadId: string,
		turn: string | undefined,
	): Promise<{ payload?: string } | null> {
		if (turn === undefined) return {};
		const row = await this.jobs.findUnique({
			where: { threadId },
			select: { payload: true },
		});
		const payload = String(row?.payload ?? "");
		return row && turnIdOf(payload, threadId) === turn ? { payload } : null;
	}

	async cancelIfPending(threadId: string, turn?: string): Promise<boolean> {
		const its = await this.ofTurn(threadId, turn);
		if (!its) return false;
		const { count } = await this.jobs.updateMany({
			where: { threadId, status: "pending", ...its },
			data: {
				status: "cancelled",
				claimedBy: null,
				finishedAt: clock.date(),
				lastError: "Cancelled before it was claimed",
			},
		});
		return count === 1;
	}

	async cancelOrphanedRun(threadId: string, turn?: string): Promise<boolean> {
		const its = await this.ofTurn(threadId, turn);
		if (!its) return false;
		const { count } = await this.jobs.updateMany({
			where: { threadId, status: "running", ...its },
			data: {
				status: "cancelled",
				claimedBy: null,
				finishedAt: clock.date(),
				lastError: "Cancelled while no run held the claim",
			},
		});
		return count === 1;
	}

	async failRunning(reason: string): Promise<string[]> {
		const running = await this.jobs.findMany({
			where: { status: "running" },
			select: { id: true, threadId: true },
		});
		if (running.length === 0) return [];

		await this.jobs.updateMany({
			where: { status: "running" },
			data: {
				status: "failed",
				claimedBy: null,
				finishedAt: clock.date(),
				lastError: reason,
			},
		});
		return running.map((row) => String(row.threadId));
	}

	async scheduledPastDeadline(
		now: Date = clock.date(),
	): Promise<Array<{ id: string; threadId: string }>> {
		const rows = await this.jobs.findMany({
			where: { status: "pending", kind: SCHEDULED_KIND, startBy: { lt: now } },
			select: { id: true, threadId: true },
		});
		return rows.map((r) => ({
			id: String(r.id),
			threadId: String(r.threadId),
		}));
	}

	async expireScheduledJob(
		jobId: string,
		now: Date = clock.date(),
	): Promise<boolean> {
		// The guard repeats the read's filter, so a row re-armed since is left alone (adversary OBJ-012).
		const { count } = await this.jobs.updateMany({
			where: {
				id: jobId,
				status: "pending",
				kind: SCHEDULED_KIND,
				startBy: { lt: now },
			},
			data: { status: "cancelled", finishedAt: now, lastError: "host_busy" },
		});
		return count === 1;
	}

	async expireScheduled(now: Date = clock.date()): Promise<string[]> {
		const expired: string[] = [];
		for (const row of await this.scheduledPastDeadline(now))
			if (await this.expireScheduledJob(row.id, now))
				expired.push(row.threadId);
		return expired;
	}
}

/** The turn a job's payload runs; a payload from before turn ids gets one fixed per run (#1334 L3). */
export function turnIdOf(payload: string, id: string): string {
	try {
		const turn = (JSON.parse(payload) as { turn?: { id?: unknown } }).turn;
		if (typeof turn?.id === "string") return turn.id;
	} catch {
		// An unreadable payload is a legacy one.
	}
	return `legacy-${id}`;
}

/** What a stop of the thread means now: the message its run is at, else the turn its job starts. */
export function rootOf(
	job: { payload: string; root: string | null } | null | undefined,
	id: string,
): string {
	return job ? (job.root ?? turnIdOf(job.payload, id)) : "none";
}

/** A new turn gets its id here; a continuation's payload already carries its turn's (#1334 L3). */
export function withTurn(payload: string): string {
	let data: unknown;
	try {
		data = JSON.parse(payload);
	} catch {
		return payload;
	}
	if (!data || typeof data !== "object" || "turn" in data) return payload;
	return JSON.stringify({ ...data, turn: { id: randomUUID(), retries: 0 } });
}
