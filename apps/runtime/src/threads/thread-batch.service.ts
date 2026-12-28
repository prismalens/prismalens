// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
	type CountThreadBatch,
	isWorkflowLive,
	LIVE_WORKFLOW_STATUSES,
	SETTLE_UNDO_MS,
	type SettledBy,
	type ThreadBatchAction,
	type ThreadBatchCount,
	type ThreadBatchOutcome,
	type ThreadBatchResult,
	type UndoableBatches,
	type UndoThreadBatchResult,
} from "@prismalens/wire";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { every, wait } from "../agents/engine/wait.js";
import { stopThreadScripts } from "../agents/harness/thread-scripts.js";
import * as clock from "../host/clock.js";
import { Logger } from "../host/logger/index.js";
import type { Prisma } from "../store/index.js";
import type { PrismaService } from "../store/prisma/prisma.service.js";
import { liveChanges } from "../transport/live/live-changes.js";
import type { DispatchService } from "./dispatch/dispatch.service.js";
import { stopThread } from "./runs/stop-thread.js";
import type { ThreadRunsService } from "./runs/thread-runs.service.js";
import { isSettled } from "./settled.js";
import { SIDE_QUESTION } from "./side-question.js";
import {
	OWN_FOLDER,
	type ThreadLifecycleService,
	worktreeVerdicts,
} from "./thread-lifecycle.service.js";
import type { ThreadsService } from "./threads.service.js";
import { AGENT_STARTED } from "./tree/tree-text.js";

const LIVE = [...LIVE_WORKFLOW_STATUSES] as string[];
/** Rows one statement names. */
const CHUNK = 500;
/** Writes one transaction holds, so other writers get the database between them. */
const WRITES = 100;
/** The default 5 s fails a whole batch on a loaded disk. */
const WRITE_LIMIT = { timeout: 60_000, maxWait: 60_000 };
/** Names a confirm lists before it only counts. */
const NAMED = 5;
/** Folders read by git at once. */
const GIT_AT_ONCE = 8;
const READ_AT_ONCE = 25;
const PURGE_EVERY_MS = 30_000;
/** After Undo's deadline, so an Undo already being written lands first. */
const PURGE_GRACE_MS = 500;
const KEEP_BATCHES_MS = 24 * 60 * 60_000;

/** One thread of a batch; `side` is a side question, which goes with the thread it was asked in. */
interface Item {
	id: string;
	title: string | null;
	side?: boolean;
	sessionId?: string;
	/** What Undo writes back, read when the batch was applied. */
	prior?: {
		at: string | null;
		teardownAt?: string | null;
		settledBy?: string | null;
		settleEnds?: string | null;
	};
	outcome?: ThreadBatchOutcome["outcome"];
	reason?: string;
}

const ROW = {
	id: true,
	title: true,
	status: true,
	parentId: true,
	settledAt: true,
	archivedAt: true,
	deleteAt: true,
	teardownAt: true,
	settledBy: true,
	settleEnds: true,
	lastActivityAt: true,
	updatedAt: true,
} satisfies Prisma.ThreadSelect;
type Row = Prisma.ThreadGetPayload<{ select: typeof ROW }>;

function chunks<T>(list: readonly T[], size = CHUNK): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
const dateOf = (s: string | null | undefined) => (s ? new Date(s) : null);

/**
 * One action on many threads (#1334 L16). A count fixes the set; applying it gives each
 * thread its own outcome. Undo writes back what a settle, archive or delete changed until
 * its deadline, and a deleted thread's rows and files stay until that has passed.
 */
export class ThreadBatchService {
	private readonly logger = new Logger({ context: "ThreadBatch" });
	/** The ends of Undo windows still to come. */
	private readonly undoing = Scope.makeUnsafe();
	private readonly purging = Semaphore.makeUnsafe(1);

	constructor(
		private readonly prisma: PrismaService,
		private readonly threads: ThreadsService,
		private readonly lifecycle: ThreadLifecycleService,
		private readonly threadRuns: ThreadRunsService,
		private readonly dispatch: DispatchService,
	) {}

	/** The first pass, a second after the start, is for threads a restart left due inside an Undo window. */
	readonly lifetime = Effect.andThen(
		Effect.addFinalizer(() => Scope.close(this.undoing, Exit.void)),
		every(
			PURGE_EVERY_MS,
			() => this.purgeDue(),
			(e) => this.purgeFailed(e),
			{ first: 1_000 },
		),
	);

	// ---------- count ----------

	/** Fixes the set and says what applying it would do; an agent's holds only what it can read, never itself. */
	async count(
		input: CountThreadBatch,
		by?: { byThread: string; canRead: (id: string) => Promise<boolean> },
	): Promise<ThreadBatchCount> {
		const byThread = by?.byThread ?? null;
		const { action, filter } = input;
		const ids =
			input.ids ??
			(filter?.startedBy
				? await this.startedBy(filter.startedBy, filter)
				: await this.threads.matching(filter ?? {}));
		const found = (await this.rows([...new Set(ids)])).filter(
			(r) =>
				!r.deleteAt &&
				r.id !== byThread &&
				// A filter takes only what Stop can act on; a named thread gets its own answer.
				(action !== "stop" || !!input.ids || isWorkflowLive(r.status)),
		);
		const rows = by ? await readable(found, by.canRead) : found;
		const side = action === "delete" ? await this.sideQuestions(rows) : [];
		const all = [...rows, ...side];
		const stopped =
			action === "stop" && filter?.startedBy
				? await this.prisma.subagentSession.findMany({
						where: {
							threadId: filter.startedBy,
							state: "running",
							canCancel: true,
						},
						select: { sessionId: true, title: true },
					})
				: [];
		const items: Item[] = [
			...rows.map((r) => ({ id: r.id, title: r.title })),
			...side.map((r) => ({ id: r.id, title: r.title, side: true })),
			...stopped.map((s) => ({
				id: filter?.startedBy as string,
				title: s.title,
				sessionId: s.sessionId,
			})),
		];
		const batch = await this.prisma.threadBatch.create({
			data: { action, byThread, items: JSON.stringify(items) },
			select: { id: true },
		});
		const running = all.filter((r) => isWorkflowLive(r.status));
		const named = (r: Row) => ({ id: r.id, title: r.title });
		return {
			batchId: batch.id,
			action,
			threads: rows.length,
			sideQuestions: side.length,
			running: running.length,
			runningThreads: running.slice(0, NAMED).map(named),
			subagents:
				action === "delete"
					? await this.subagentsOf(rows.map((r) => r.id))
					: stopped.length,
			worktrees:
				action === "delete" ? await this.unsaved(all.map((r) => r.id)) : [],
			...(await this.messages(action === "delete" ? all.map((r) => r.id) : [])),
		};
	}

	/** Messages still waiting in these threads' lines, and how many of them hold an unfinished edit. */
	private async messages(
		ids: readonly string[],
	): Promise<Pick<ThreadBatchCount, "waiting" | "editing">> {
		let waiting = 0;
		let editing = 0;
		for (const part of chunks(ids)) {
			const { _count } = await this.prisma.queueItem.aggregate({
				where: {
					threadId: { in: part },
					state: "waiting",
					kind: "message",
				},
				_count: { _all: true, editId: true },
			});
			waiting += _count._all;
			editing += _count.editId;
		}
		return { waiting, editing };
	}

	private async subagentsOf(ids: readonly string[]): Promise<number> {
		let n = 0;
		for (const part of chunks(ids))
			n += await this.prisma.subagentSession.count({
				where: { threadId: { in: part } },
			});
		return n;
	}

	/** Threads this one's agent started, narrowed by the rest of the filter. */
	private async startedBy(
		parentId: string,
		{ startedBy: _s, ...rest }: NonNullable<CountThreadBatch["filter"]>,
	): Promise<string[]> {
		const rows = await this.prisma.thread.findMany({
			where: { ...AGENT_STARTED, parentId },
			select: { id: true },
		});
		const ids = rows.map((r) => r.id);
		if (!Object.values(rest).some((v) => v !== undefined)) return ids;
		const matching = new Set(await this.threads.matching(rest));
		return ids.filter((id) => matching.has(id));
	}

	private async rows(ids: readonly string[]): Promise<Row[]> {
		const out: Row[] = [];
		for (const part of chunks(ids))
			out.push(
				...(await this.prisma.thread.findMany({
					where: { id: { in: part } },
					select: ROW,
				})),
			);
		return out;
	}

	/** Their side questions: asked inside a thread and in no list, so they end with it. */
	private async sideQuestions(of: readonly Row[]): Promise<Row[]> {
		const seen = new Set(of.map((r) => r.id));
		const out: Row[] = [];
		for (const part of chunks([...seen]))
			out.push(
				...(await this.prisma.thread.findMany({
					where: { parentId: { in: part }, role: SIDE_QUESTION },
					select: ROW,
				})),
			);
		return out.filter((r) => !seen.has(r.id));
	}

	/** PrismaLens's own folders holding work that is nowhere else; releasing them keeps the files. */
	private async unsaved(
		ids: readonly string[],
	): Promise<ThreadBatchCount["worktrees"]> {
		const out: ThreadBatchCount["worktrees"] = [];
		for (const part of chunks(ids)) {
			const rows = await this.prisma.thread.findMany({
				where: { id: { in: part }, workspace: { not: null } },
				select: { id: true, workspace: true },
			});
			for (const some of chunks(rows, GIT_AT_ONCE))
				for (const verdicts of await Promise.all(
					some.map((r) => worktreeVerdicts(r)),
				))
					for (const v of verdicts)
						if (v.action === "keep" && v.reason !== OWN_FOLDER)
							out.push({ dir: v.dir, reason: v.reason ?? "" });
		}
		return out;
	}

	// ---------- apply ----------

	async isCounted(batchId: string): Promise<boolean> {
		return !!(await this.prisma.threadBatch.findFirst({
			where: { id: batchId, state: "counted" },
			select: { id: true },
		}));
	}

	/** Applies a counted batch once; a repeat gets the first one's answer. */
	async apply(batchId: string): Promise<ThreadBatchResult> {
		const batch = await this.prisma.threadBatch.findUnique({
			where: { id: batchId },
		});
		if (!batch) throw gone();
		const action = batch.action as ThreadBatchAction;
		const items = JSON.parse(batch.items) as Item[];
		const { count } = await this.prisma.threadBatch.updateMany({
			where: { id: batchId, state: "counted" },
			data: { state: "applied", at: clock.date() },
		});
		if (!count) {
			if (batch.state === "counted" || items.some((i) => !i.outcome))
				throw new ORPCError("CONFLICT", {
					message: "This is already being applied.",
				});
			return this.resultOf(batchId, action, items, batch.undoUntil);
		}
		let undoUntil: Date | null = null;
		if (action === "stop") await this.stopAll(items, batch.byThread);
		else if (action === "settle")
			undoUntil = await this.settleAll(batchId, items, batch.byThread);
		else if (action === "archive")
			undoUntil = await this.archiveAll(batchId, items);
		else undoUntil = await this.deleteAll(batchId, items);
		await this.prisma.threadBatch.update({
			where: { id: batchId },
			data: { items: JSON.stringify(items) },
		});
		liveChanges.noteTopic("threads");
		liveChanges.noteTopic("attention");
		return this.resultOf(batchId, action, items, undoUntil);
	}

	private resultOf(
		batchId: string,
		action: ThreadBatchAction,
		items: readonly Item[],
		undoUntil: Date | null,
	): ThreadBatchResult {
		const outcomes = items.flatMap(
			({
				id,
				title,
				sessionId,
				side,
				outcome,
				reason,
			}): ThreadBatchOutcome[] =>
				outcome && !side
					? [
							{
								id,
								title,
								outcome,
								...(sessionId ? { sessionId } : {}),
								...(reason ? { reason } : {}),
							},
						]
					: [],
		);
		const done = outcomes.filter((o) => o.outcome === "done").length;
		return {
			batchId,
			action,
			outcomes,
			done,
			undoUntil: done ? iso(undoUntil) : null,
		};
	}

	/** `byThread`: the thread whose agent asked for it; null for the user's own. */
	private async stopAll(items: Item[], byThread: string | null): Promise<void> {
		const rows = await this.byId(items);
		const who = await this.asker(byThread);
		const by = who.by === "thread" ? who : null;
		for (const item of items) {
			if (item.sessionId) {
				const asked = this.dispatch.cancelSubagent(item.id, item.sessionId);
				if (asked) item.outcome = "done";
				else
					skip(item, asked === null ? "It has ended." : "Its agent refused.");
				continue;
			}
			const row = rows.get(item.id);
			if (!row || !isWorkflowLive(row.status)) {
				skip(item, "It is not running.");
				continue;
			}
			await this.each(item, () =>
				stopThread(this.threadRuns, this.dispatch, row, by),
			);
		}
	}

	private async settleAll(
		batchId: string,
		items: Item[],
		byThread: string | null,
	): Promise<Date> {
		let rows = await this.byId(items);
		const live: string[] = [];
		for (const item of items) {
			const row = rows.get(item.id);
			if (!row || row.deleteAt) skip(item, "It was deleted.");
			else if (isSettled(row)) skip(item, "It is already settled.");
			else if (isWorkflowLive(row.status)) live.push(item.id);
		}
		// A run that does not end in time is refused below, by its row.
		await this.lifecycle.stopRunning(live).catch((e: unknown) => {
			if (!(e instanceof ORPCError)) throw e;
		});
		await this.lifecycle.endProcesses(live);
		rows = await this.byId(items);
		const at = clock.date();
		const undoUntil = new Date(at.getTime() + SETTLE_UNDO_MS);
		const writes: [Item, Row][] = [];
		for (const item of items) {
			if (item.outcome) continue;
			const row = rows.get(item.id);
			if (!row) skip(item, "It was deleted.");
			else if (isWorkflowLive(row.status))
				refuse(item, "Its run did not stop in time.");
			else {
				item.prior = {
					at: iso(row.settledAt),
					teardownAt: iso(row.teardownAt),
					settledBy: row.settledBy,
					settleEnds: row.settleEnds,
				};
				writes.push([item, row]);
			}
		}
		stopThreadScripts(writes.map(([item]) => item.id));
		await this.keepPrior(batchId, items, at, undoUntil);
		const settledBy = JSON.stringify(await this.asker(byThread));
		await this.write(writes, (r) => ({
			where: { id: r.id, status: { notIn: LIVE }, deleteAt: null },
			data: {
				settledAt: at,
				teardownAt: undoUntil,
				settleActionId: batchId,
				settledBy,
				settleEnds: null,
			},
		}));
		return undoUntil;
	}

	/** Who asked for it, as each row keeps it: the agent's thread, or the person. */
	private async asker(
		byThread: string | null,
	): Promise<Extract<SettledBy, { by: "thread" | "person" }>> {
		if (!byThread) return { by: "person" };
		const row = await this.prisma.thread.findUnique({
			where: { id: byThread },
			select: { title: true },
		});
		return { by: "thread", id: byThread, title: row?.title ?? null };
	}

	private async archiveAll(batchId: string, items: Item[]): Promise<Date> {
		const rows = await this.byId(items);
		const at = clock.date();
		const undoUntil = new Date(at.getTime() + SETTLE_UNDO_MS);
		const writes: [Item, Row][] = [];
		for (const item of items) {
			const row = rows.get(item.id);
			if (!row || row.deleteAt) skip(item, "It was deleted.");
			else if (row.archivedAt) skip(item, "It is already archived.");
			else if (isWorkflowLive(row.status))
				refuse(item, "Stop the thread before you archive it.");
			else {
				item.prior = { at: null };
				writes.push([item, row]);
			}
		}
		await this.keepPrior(batchId, items, at, undoUntil);
		await this.write(writes, (r) => ({
			where: { id: r.id, archivedAt: null, status: { notIn: LIVE } },
			data: { archivedAt: at },
		}));
		return undoUntil;
	}

	/** Hides the threads and their side questions now; {@link purge} removes them once Undo has passed. */
	private async deleteAll(batchId: string, items: Item[]): Promise<Date> {
		const rows = await this.byId(items);
		const at = clock.date();
		const undoUntil = new Date(at.getTime() + SETTLE_UNDO_MS);
		// One asked since the count goes too: nothing else leads to it.
		const known = new Set(items.map((i) => i.id));
		for (const r of await this.sideQuestions([...rows.values()]))
			if (!known.has(r.id)) {
				items.push({ id: r.id, title: r.title, side: true });
				rows.set(r.id, r);
			}
		const writes: [Item, Row][] = [];
		for (const item of items) {
			const row = rows.get(item.id);
			if (!row || row.deleteAt) skip(item, "It was already deleted.");
			else {
				item.prior = { at: null };
				writes.push([item, row]);
			}
		}
		await this.keepPrior(batchId, items, at, undoUntil);
		await this.write(
			writes,
			(r) => ({
				where: { id: r.id, deleteAt: null },
				data: { deleteAt: undoUntil },
			}),
			"It was already deleted.",
		);
		liveChanges.noteTopic("schedules");
		Effect.runFork(
			wait(SETTLE_UNDO_MS + PURGE_GRACE_MS, true).pipe(
				Effect.andThen(
					Effect.uninterruptible(
						Effect.promise(() =>
							this.purgeDue().catch((e) => this.purgeFailed(e)),
						),
					),
				),
				Effect.forkIn(this.undoing),
			),
		);
		return undoUntil;
	}

	/** Before the first write, so a crash part-way leaves Undo everything it needs. */
	private async keepPrior(
		batchId: string,
		items: readonly Item[],
		at: Date,
		undoUntil: Date,
	): Promise<void> {
		await this.prisma.threadBatch.update({
			where: { id: batchId },
			data: { items: JSON.stringify(items), at, undoUntil },
		});
	}

	/** One conditional write per thread; a flag never moves `updatedAt`, which orders the list (#1020). */
	private async write(
		writes: readonly [Item, Row][],
		change: (row: Row) => {
			where: Prisma.ThreadWhereInput;
			data: Prisma.ThreadUpdateManyMutationInput;
		},
		lost = "It changed meanwhile.",
	): Promise<void> {
		for (const part of chunks(writes, WRITES)) {
			const wrote = await this.prisma.$transaction(async (tx) => {
				const counts: number[] = [];
				for (const [, row] of part) {
					const { where, data } = change(row);
					const { count } = await tx.thread.updateMany({
						where,
						data: { ...data, updatedAt: row.updatedAt },
					});
					counts.push(count);
				}
				return counts;
			}, WRITE_LIMIT);
			for (const [i, [item]] of part.entries())
				if (wrote[i]) item.outcome = "done";
				else skip(item, lost);
		}
	}

	private async byId(items: readonly Item[]): Promise<Map<string, Row>> {
		const rows = await this.rows([...new Set(items.map((i) => i.id))]);
		return new Map(rows.map((r) => [r.id, r]));
	}

	private async each(item: Item, work: () => Promise<unknown>): Promise<void> {
		try {
			await work();
			item.outcome = "done";
		} catch (e) {
			this.logger.warn(`Batch action on ${item.id} failed: ${String(e)}`);
			refuse(item, e instanceof Error ? e.message : "It failed.");
		}
	}

	// ---------- undo ----------

	/** What agents did that a person can still take back. */
	async undoable(): Promise<UndoableBatches> {
		const rows = await this.prisma.threadBatch.findMany({
			where: {
				state: "applied",
				byThread: { not: null },
				undoUntil: { gt: clock.date() },
			},
			orderBy: { at: "asc" },
		});
		return {
			batches: rows.flatMap((r) => {
				const done = (JSON.parse(r.items) as Item[]).filter(
					(i) => i.outcome === "done",
				).length;
				return done && r.byThread && r.undoUntil
					? [
							{
								batchId: r.id,
								action: r.action as ThreadBatchAction,
								byThread: r.byThread,
								done,
								undoUntil: r.undoUntil.toISOString(),
							},
						]
					: [];
			}),
		};
	}

	/** Writes back each thread this batch changed, where nothing has changed it since. */
	async undo(batchId: string): Promise<UndoThreadBatchResult> {
		const batch = await this.prisma.threadBatch.findUnique({
			where: { id: batchId },
		});
		if (!batch) throw gone();
		const { at, undoUntil } = batch;
		if (!at || !undoUntil)
			throw new ORPCError("CONFLICT", { message: "Nothing to undo." });
		if (batch.state !== "undone" && undoUntil <= clock.date())
			throw new ORPCError("CONFLICT", { message: "Already ended" });
		const { count } = await this.prisma.threadBatch.updateMany({
			where: { id: batchId, state: "applied" },
			data: { state: "undone" },
		});
		if (!count) return { batchId, restored: 0 };
		const items = (JSON.parse(batch.items) as Item[]).filter((i) => i.prior);
		const rows = await this.byId(items);
		const back = items.flatMap((i): [Item, Row][] => {
			const row = rows.get(i.id);
			return row ? [[{ ...i, outcome: undefined }, row]] : [];
		});
		const prior = new Map(items.map((i) => [i.id, i.prior]));
		await this.write(back, (r) => {
			const was = prior.get(r.id);
			switch (batch.action as ThreadBatchAction) {
				case "settle":
					return {
						where: { id: r.id, settledAt: at },
						data: {
							settledAt: dateOf(was?.at),
							teardownAt: dateOf(was?.teardownAt),
							settleActionId: randomUUID(),
							settledBy: was?.settledBy ?? null,
							settleEnds: was?.settleEnds ?? null,
						},
					};
				case "archive":
					return {
						where: { id: r.id, archivedAt: at },
						data: { archivedAt: null },
					};
				default:
					return {
						where: { id: r.id, deleteAt: undoUntil },
						data: { deleteAt: null },
					};
			}
		});
		liveChanges.noteTopic("threads");
		liveChanges.noteTopic("attention");
		liveChanges.noteTopic("schedules");
		return {
			batchId,
			restored: back.filter(([i]) => i.outcome === "done" && !i.side).length,
		};
	}

	// ---------- the end of a delete ----------

	private purgeDue(): Promise<void> {
		return this.purge(new Date(clock.now() - PURGE_GRACE_MS));
	}

	private purgeFailed(e: unknown): void {
		this.logger.warn(`Removing deleted threads failed: ${String(e)}`);
	}

	/** Removes threads whose Undo deadline passed. One that cannot end yet stays due for the next pass. */
	purge(now: Date = clock.date()): Promise<void> {
		return Effect.runPromise(
			this.purging.withPermit(Effect.promise(() => this.removeDue(now))),
		);
	}

	private async removeDue(now: Date): Promise<void> {
		await this.prisma.threadBatch.deleteMany({
			where: { createdAt: { lt: new Date(now.getTime() - KEEP_BATCHES_MS) } },
		});
		const due = await this.prisma.thread.findMany({
			where: { deleteAt: { lte: now } },
			select: { id: true },
		});
		if (!due.length) return;
		const ids = due.map((d) => d.id);
		for (const part of chunks(ids))
			await this.lifecycle.stopRunning(part).catch((e: unknown) => {
				if (!(e instanceof ORPCError)) throw e;
			});
		const live = new Set(
			(await this.rows(ids))
				.filter((r) => isWorkflowLive(r.status))
				.map((r) => r.id),
		);
		for (const id of ids) {
			if (live.has(id)) continue;
			try {
				await this.lifecycle.endProcesses([id]);
				// Releases its folders by their own guards: unsaved work stays on disk.
				await this.lifecycle.endDeleted(id, now);
				await this.threadRuns.delete(id);
			} catch (e) {
				this.logger.warn(`Kept deleted thread ${id} for now: ${String(e)}`);
			}
		}
		liveChanges.noteTopic("threads");
		liveChanges.noteTopic("attention");
	}
}

async function readable(
	rows: readonly Row[],
	canRead: (id: string) => Promise<boolean>,
): Promise<Row[]> {
	const out: Row[] = [];
	for (const part of chunks(rows, READ_AT_ONCE)) {
		const can = await Promise.all(part.map((r) => canRead(r.id)));
		out.push(...part.filter((_, i) => can[i]));
	}
	return out;
}

const gone = () =>
	new ORPCError("NOT_FOUND", { message: "Count the threads again." });

function skip(item: Item, reason: string): void {
	item.outcome = "skipped";
	item.reason = reason;
}

function refuse(item: Item, reason: string): void {
	item.outcome = "refused";
	item.reason = reason;
}
