// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import {
	Inject,
	Injectable,
	type OnModuleDestroy,
	type OnModuleInit,
	Optional,
} from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import {
	DEFAULT_SETTLE_AFTER_DAYS,
	isWorkflowTerminal,
	LIVE_WORKFLOW_STATUSES,
	RunWorkspaceSchema,
	type SettleEnds,
	type SettlePreview,
	type WorktreeVerdict,
} from "@prismalens/contracts";
import type { Prisma } from "@prismalens/database";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { gitEnv } from "../../core/harness/git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	outsideRepository,
	spawnGit,
} from "../../core/harness/git-spawn.js";
import { stopThreadScripts } from "../../core/harness/thread-scripts.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import {
	EVENT_BUS,
	type EventBus,
} from "../../infrastructure/dispatch/event-bus.js";
import { endLeftovers } from "../../infrastructure/dispatch/harness-receipt.js";
import {
	releaseSettledWorkspace,
	runDirFor,
} from "../../infrastructure/dispatch/investigation-run.js";
import { ThreadQueue } from "../../infrastructure/queue/thread-queue.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { ThreadCommandsService } from "../commands/thread-commands.service.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { OPEN_FIRES } from "../wakes/stop-pause.js";
import { OUTSTANDING } from "./outstanding.js";
import { endSubscriptions, LIVE_SUB_STATES } from "./pr-subscriptions/ends.js";
import { type Ended, endedLine, isSettled } from "./settled.js";
import { readSettleAfterDays, settleEndsOf } from "./thread-status.service.js";
import { recordWatchEvent } from "./watch-events.js";

export { type Ended, endedLine, endedNote, isSettled } from "./settled.js";

/** The teardown pass runs this often; a teardown fires at most this late after Undo's window. */
const TEARDOWN_EVERY_MS = 30_000;
const DAY_MS = 24 * 60 * 60_000;
const LIVE = [...LIVE_WORKFLOW_STATUSES] as string[];

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;
/** Why a folder the person chose stays: PrismaLens never touches it. */
export const OWN_FOLDER = "Your own folder: left as it is";
const NOTHING_ENDED: Ended = { wakes: 0, watches: 0, crons: 0, cronNames: [] };
const isDue = (r: { teardownAt: Date | null }, now: Date) =>
	r.teardownAt !== null && r.teardownAt <= now;

/**
 * The thread lifecycle (#1024 surface F): what settling a block would end, the
 * stop it needs, and the teardown once Undo's window closes. Jobs live in the
 * database and run on the server's loops, never on a session or an open window.
 */
@Injectable()
export class ThreadLifecycleService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger({ context: "ThreadLifecycle" });
	private timer: ReturnType<typeof setInterval> | undefined;
	private boot: ReturnType<typeof setTimeout> | undefined;
	private ticking: Promise<void> | null = null;

	constructor(
		private readonly prisma: PrismaService,
		private readonly dispatch: DispatchService,
		private readonly investigations: InvestigationsService,
		@Inject(EVENT_BUS) private readonly bus: EventBus,
		@Optional() private readonly commands?: ThreadCommandsService,
		@Optional() private readonly queue?: ThreadQueue,
	) {}

	onModuleInit(): void {
		// The boot pass ends what a restart inside an Undo window left waiting.
		const run = () => {
			// The loop skips its turn while a pass runs, so a slow one never collects waiters.
			if (this.ticking) return;
			void this.tick().catch((e) =>
				this.logger.warn(`A settle teardown pass failed: ${String(e)}`),
			);
		};
		this.boot = clock.setTimeout(run, 1_000);
		this.boot.unref?.();
		this.timer = clock.setInterval(run, TEARDOWN_EVERY_MS);
		this.timer.unref?.();
	}

	/** The database closes after this, so a pass in flight ends first. */
	async onModuleDestroy(): Promise<void> {
		clock.clearTimeout(this.boot);
		clock.clearInterval(this.timer);
		await this.ticking?.catch(() => undefined);
	}

	async tick(now: Date = clock.date()): Promise<void> {
		// One pass at a time; a caller that waits gets the end of the one in flight.
		if (this.ticking) return this.ticking;
		this.ticking = (async () => {
			await this.teardownDue(now);
			await this.autoSettle(now);
		})().finally(() => {
			this.ticking = null;
		});
		await this.ticking;
	}

	/** The settle's block: the thread alone, or nothing when it is gone. */
	async block(id: string): Promise<string[]> {
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: { id: true },
		});
		return row ? [id] : [];
	}

	/** What settling `id`'s block would end, counted exactly, with a verdict per worktree. */
	async preview(id: string): Promise<SettlePreview> {
		// Threads the block started are siblings: settling never ends them (#1101 cat 20).
		const all = await this.block(id);
		const [wakes, subscriptions, crons, commands, running, rows] =
			await Promise.all([
				this.prisma.threadWake.count({
					where: { investigationId: { in: all }, state: "pending" },
				}),
				this.prisma.prSubscription.count({
					where: {
						investigationId: { in: all },
						state: { in: [...LIVE_SUB_STATES] },
					},
				}),
				this.prisma.cronJob.count({ where: { investigationId: { in: all } } }),
				this.commands?.running(all) ?? 0,
				this.prisma.investigation.count({
					where: { id: { in: all }, status: { in: LIVE } },
				}),
				this.prisma.investigation.findMany({
					where: { id: { in: all } },
					select: { id: true, workspace: true },
				}),
			]);
		const worktrees: WorktreeVerdict[] = [];
		for (const r of rows) worktrees.push(...(await worktreeVerdicts(r)));
		return {
			wakes,
			watches: subscriptions,
			crons,
			commands,
			running,
			worktrees,
		};
	}

	/** Live runs among these threads, for Settle's last look before it commits. */
	liveCount(ids: readonly string[]): Promise<number> {
		return this.prisma.investigation.count({
			where: { id: { in: [...ids] }, status: { in: LIVE } },
		});
	}

	/** How long Settle waits for a stopped run to reach a terminal state. */
	stopWaitMs = 10_000;

	/** Settle's stop: the run's process ends, and its last writes land, before this returns; its jobs wait for the teardown. */
	async stopRunning(ids: readonly string[]): Promise<number> {
		const live = await this.prisma.investigation.findMany({
			where: { id: { in: [...ids] }, status: { in: LIVE } },
			select: { id: true, status: true },
		});
		const why = "Stopped when the thread was settled";
		const asked: string[] = [];
		for (const row of live) {
			if (
				row.status === "pending" &&
				(await this.dispatch.cancelPendingJob(row.id))
			) {
				if (!(await this.investigations.cancelPending(row.id)))
					asked.push(row.id);
				continue;
			}
			await this.investigations.markStopRequested(row.id);
			if ((await this.dispatch.requestCancel(row.id)) === 0) {
				await this.dispatch.cancelOrphanedRun(row.id);
				if (!(await this.investigations.cancelPending(row.id)))
					asked.push(row.id);
			} else asked.push(row.id);
		}
		await this.untilEnded(asked);
		return live.length;
	}

	/** Ends at once these threads' commands and what their runs left running, by the trees they recorded (#1101 settle.cleanup). */
	async endProcesses(ids: readonly string[]): Promise<number> {
		stopThreadScripts(ids);
		let ended = (await this.commands?.stop(ids)) ?? 0;
		for (const id of ids)
			ended += await endLeftovers(runDirFor(id)).catch((e) => {
				this.logger.warn(`Could not end what thread ${id} left running`, e);
				return 0;
			});
		return ended;
	}

	/** A cancel only asks: the run's final usage flush lands after it, so Settle waits for the end, or refuses. */
	private async untilEnded(ids: string[]): Promise<void> {
		const deadline = clock.now() + this.stopWaitMs;
		let waiting = ids;
		while (waiting.length) {
			const live = await this.prisma.investigation.findMany({
				where: { id: { in: waiting }, status: { in: LIVE } },
				select: { id: true },
			});
			if (!live.length) return;
			if (clock.now() >= deadline)
				throw new ORPCError("CONFLICT", {
					message: `${plural(live.length, "run")} did not stop in time. Try again in a moment.`,
					data: { reason: "running", running: live.length },
				});
			waiting = live.map((r) => r.id);
			await clock.sleep(100);
		}
	}

	/**
	 * Ends everything these threads started (#1024 surface F): every pending wake,
	 * PR watch, feed and cron job, open proposals, old waits, and its chain's allowance.
	 * The summary rides the thread's next turn and is written into the thread.
	 * Only a thread whose settle still stands and is due; one reopened since keeps everything.
	 */
	async endThread(
		ids: readonly string[],
		now: Date = clock.date(),
	): Promise<Ended> {
		return (await this.end(ids, "due", now)) ?? NOTHING_ENDED;
	}

	/**
	 * Checks in the transaction that ends the jobs, so nothing lands between: `idle` ends nothing when any
	 * thread no longer matches what picked it, `due` leaves out a thread reopened since.
	 */
	private async end(
		ids: readonly string[],
		only: { idle: Prisma.InvestigationWhereInput } | "due",
		now: Date = clock.date(),
	): Promise<Ended | null> {
		let list = [...ids];
		if (!list.length) return NOTHING_ENDED;
		const ended = await this.prisma.$transaction(async (tx) => {
			if (
				only !== "due" &&
				(await tx.investigation.count({
					where: { AND: [only.idle, { id: { in: list } }] },
				})) !== list.length
			)
				return null;
			const rows = await tx.investigation.findMany({
				where: { id: { in: list } },
				select: {
					id: true,
					settledAt: true,
					lastActivityAt: true,
					updatedAt: true,
					teardownAt: true,
					settleEnds: true,
				},
			});
			if (only === "due") {
				list = rows
					.filter((r) => isDue(r, now) && isSettled(r))
					.map((r) => r.id);
				if (!list.length) return NOTHING_ENDED;
			}
			const crons = await tx.cronJob.findMany({
				where: { investigationId: { in: list } },
				select: { name: true },
			});
			const wakes = await tx.threadWake.updateMany({
				where: { investigationId: { in: list }, state: "pending" },
				data: { state: "cancelled", doneAt: now },
			});
			const subs = await endSubscriptions(
				tx,
				{ investigationId: { in: list } },
				"settled",
				now,
			);
			await tx.cronJob.deleteMany({ where: { investigationId: { in: list } } });
			await tx.cronFire.updateMany({
				where: {
					investigationId: { in: list },
					outcome: { in: OPEN_FIRES },
				},
				data: { outcome: "cancelled", heldBy: null },
			});
			await this.queue?.takeBackJobs(tx, list);
			await tx.proposal.updateMany({
				where: { threadId: { in: list }, state: "open" },
				data: { state: "dismissed", decidedAt: now },
			});
			await tx.pendingAction.updateMany({
				where: { callerId: { in: list }, state: "pending" },
				data: { state: "cancelled", decidedAt: now },
			});
			await tx.threadWait.deleteMany({ where: { waiterId: { in: list } } });
			await tx.treeAllowance.deleteMany({ where: { rootId: { in: list } } });
			const all: Ended = {
				wakes: wakes.count,
				watches: subs.length,
				crons: crons.length,
				cronNames: crons.map((c) => c.name).slice(0, 3),
			};
			const line = endedLine(all);
			// Nothing was left to end after all: a promise to end it goes. Counts an earlier, unfinished pass ended stay.
			if (!line && list.length === 1)
				for (const r of rows.filter(
					(r) => list.includes(r.id) && !settleEndsOf(r)?.doneAt,
				))
					await tx.investigation.update({
						where: { id: r.id },
						data: { settleEnds: null, updatedAt: r.updatedAt },
					});
			if (line)
				for (const r of rows.filter((r) => list.includes(r.id)))
					await tx.investigation.update({
						where: { id: r.id },
						// Keeps `updatedAt`, which the settled test falls back on.
						data: {
							endedNote: line,
							// The counts are of every thread in this pass, so only one on its own can keep them.
							...(list.length === 1
								? {
										settleEnds: JSON.stringify({
											wakes: all.wakes,
											watches: all.watches,
											crons: all.crons,
											doneAt: now.toISOString(),
										} satisfies SettleEnds),
									}
								: {}),
							updatedAt: r.updatedAt,
						},
					});
			return all;
		});
		if (!ended) return null;
		stopThreadScripts(list);
		const line = endedLine(ended);
		if (line)
			for (const id of list) {
				const row = await this.prisma.investigation.findUnique({
					where: { id },
					select: { settledAt: true },
				});
				// At settledAt, so the note doesn't read as activity that un-settles it; never past
				// `now`, as Undo can restore a client-sent settledAt (#1686).
				await recordWatchEvent(
					this.prisma,
					this.bus,
					id,
					{
						kind: "jobs_ended",
						text: line,
					},
					row?.settledAt && row.settledAt < now ? row.settledAt : now,
				).catch(() => undefined);
			}
		const done = await this.prisma.investigation.findMany({
			where: { id: { in: list }, status: { notIn: LIVE } },
			select: { id: true, status: true },
		});
		for (const r of done) {
			if (!isWorkflowTerminal(r.status)) continue;
			if (only === "due") {
				if (!(await this.stillDue(r.id, now))) continue;
				// First, as what a finished run left running may hold the workspace's files. A failure
				// is thrown, so the deadline stays and the next pass tries again.
				await endLeftovers(runDirFor(r.id));
				// That can take seconds: a thread reopened meanwhile keeps its workspace.
				if (!(await this.stillDue(r.id, now))) continue;
			}
			await releaseSettledWorkspace(r.id).catch((e: unknown) =>
				this.logger.warn(`Kept ${r.id}'s workspace: ${String(e)}`),
			);
		}
		return ended;
	}

	/** Whether the settle whose deadline passed still stands, with no run started since. */
	private async stillDue(id: string, now: Date): Promise<boolean> {
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: {
				status: true,
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
				teardownAt: true,
			},
		});
		return (
			!!row &&
			isWorkflowTerminal(row.status) &&
			isDue(row, now) &&
			isSettled(row)
		);
	}

	/**
	 * Teardowns whose Undo window closed. The deadline stays on the row until the work is done,
	 * so a pass cut short by an error or a restart is due again.
	 */
	async teardownDue(now: Date = clock.date()): Promise<void> {
		const due = await this.prisma.investigation.findMany({
			where: { teardownAt: { lte: now } },
			select: {
				id: true,
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
				teardownAt: true,
			},
		});
		for (const row of due)
			try {
				// Undo or new activity unsettled it: nothing ends.
				if (isSettled(row)) await this.endThread([row.id], now);
				await this.clearTeardown(row.id, row.teardownAt);
			} catch (e) {
				this.logger.warn(`Teardown of ${row.id} failed: ${String(e)}`);
			}
	}

	/** Clears only the deadline the pass served; a later settle keeps its own. */
	private async clearTeardown(id: string, served: Date | null): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const row = await tx.investigation.findUnique({
				where: { id },
				select: { teardownAt: true, updatedAt: true },
			});
			if (!row?.teardownAt || row.teardownAt.getTime() !== served?.getTime())
				return;
			await tx.investigation.update({
				where: { id },
				data: { teardownAt: null, updatedAt: row.updatedAt },
			});
		});
	}

	/**
	 * "Settle quiet threads": a thread quiet for the settings' days,
	 * ends what it holds at once, as no one is there to undo. Outstanding work keeps it.
	 */
	async autoSettle(now: Date = clock.date()): Promise<void> {
		const days = await readSettleAfterDays(this.prisma);
		const quiet = new Date(now.getTime() - days * DAY_MS);
		// Up to and with the cutoff, as the list reads it (`isQuiet`).
		const idle: Prisma.InvestigationWhereInput = {
			teardownAt: null,
			OR: [
				{ lastActivityAt: { lte: quiet } },
				{ lastActivityAt: null, updatedAt: { lte: quiet } },
			],
			AND: { OR: [{ reopenedAt: null }, { reopenedAt: { lte: quiet } }] },
			cronJobs: { some: {} },
			autoSettle: "default",
			NOT: { OR: OUTSTANDING },
		};
		const candidates = await this.prisma.investigation.findMany({
			where: idle,
			select: { id: true },
			take: 50,
		});
		for (const { id } of candidates) await this.end([id], { idle });
	}
}

/**
 * Per directory the thread worked in: removed when clean and pushed, kept with why
 * otherwise. The user's own checkout is never touched; only its lease is released.
 */
export async function worktreeVerdicts(row: {
	id: string;
	workspace: string | null;
}): Promise<WorktreeVerdict[]> {
	const ws = RunWorkspaceSchema.safeParse(
		safeParseJsonObject(row.workspace),
	).data;
	if (!ws) return [];
	const out: WorktreeVerdict[] = [];
	for (const repo of ws.repos) {
		const dir = repo.dir;
		if (ws.layout === "in_place" || ws.layout === "folder") {
			out.push({
				threadId: row.id,
				dir,
				action: "keep",
				reason: OWN_FOLDER,
			});
			continue;
		}
		if (!existsSync(dir)) continue;
		out.push({ threadId: row.id, dir, ...(await dirVerdict(dir)) });
	}
	return out;
}

async function git(dir: string, args: string[]): Promise<string | null> {
	try {
		const { stdout } = await spawnGit(["-C", dir, ...args], {
			...outsideRepository(gitEnv({ source: "machine", coreSshCommand: null })),
			timeoutMs: GIT_PROBE_TIMEOUT_MS,
		});
		return stdout;
	} catch {
		return null;
	}
}

/** Uncommitted or untracked files always keep it; so do commits on no remote. */
async function dirVerdict(
	dir: string,
): Promise<Pick<WorktreeVerdict, "action" | "reason">> {
	const status = await git(dir, ["status", "--porcelain"]);
	if (status === null) return { action: "keep", reason: "Could not read it" };
	const dirty = status.split("\n").filter((l) => l.trim()).length;
	if (dirty)
		return { action: "keep", reason: plural(dirty, "uncommitted file") };
	const ahead = Number(
		(
			await git(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes"])
		)?.trim() ?? "0",
	);
	if (ahead > 0)
		return { action: "keep", reason: `${plural(ahead, "commit")} not pushed` };
	return { action: "remove" };
}
