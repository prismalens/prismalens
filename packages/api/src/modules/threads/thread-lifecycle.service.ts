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
	type SettlePreview,
	type WorktreeVerdict,
} from "@prismalens/contracts";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { gitEnv } from "../../core/harness/git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	outsideRepository,
	spawnGit,
} from "../../core/harness/git-spawn.js";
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
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { ThreadCommandsService } from "../commands/thread-commands.service.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { OUTSTANDING } from "./outstanding.js";
import { endSubscriptions, LIVE_SUB_STATES } from "./pr-subscriptions/ends.js";
import { type Ended, endedLine, isSettled } from "./settled.js";
import { recordWatchEvent } from "./watch-events.js";

export { type Ended, endedLine, endedNote, isSettled } from "./settled.js";

/** The teardown pass runs this often; a teardown fires at most this late after Undo's window. */
const TEARDOWN_EVERY_MS = 30_000;
const DAY_MS = 24 * 60 * 60_000;
const THREAD_SETTINGS_KEY = "threads.list";
const LIVE = [...LIVE_WORKFLOW_STATUSES] as string[];

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;
/** Why a folder the person chose stays: PrismaLens never touches it. */
export const OWN_FOLDER = "Your own folder: left as it is";
const NOTHING_ENDED: Ended = { wakes: 0, watches: 0, crons: 0, cronNames: [] };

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
	) {}

	onModuleInit(): void {
		// The boot pass ends what a restart inside an Undo window left waiting.
		const run = () =>
			void this.tick().catch((e) =>
				this.logger.warn(`A settle teardown pass failed: ${String(e)}`),
			);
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
		if (this.ticking) return;
		this.ticking = (async () => {
			await this.teardownDue(now);
			await this.autoSettle(now);
		})().finally(() => {
			this.ticking = null;
		});
		await this.ticking;
	}

	/** The settle's block: the thread, or every thread of its incident. */
	async block(id: string): Promise<string[]> {
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: { incidentId: true },
		});
		if (!row) return [];
		if (!row.incidentId) return [id];
		const rows = await this.prisma.investigation.findMany({
			where: { incidentId: row.incidentId },
			select: { id: true },
		});
		return rows.map((r) => r.id);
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
			select: { id: true, status: true, incidentId: true },
		});
		const why = "Stopped when the thread was settled";
		const asked: string[] = [];
		for (const row of live) {
			if (
				row.status === "pending" &&
				(await this.dispatch.cancelPendingJob(row.id))
			) {
				if (
					!(await this.investigations.cancelPending(
						row.id,
						row.incidentId,
						why,
					))
				)
					asked.push(row.id);
				continue;
			}
			await this.investigations.markStopRequested(row.id);
			if ((await this.dispatch.requestCancel(row.id)) === 0) {
				await this.dispatch.cancelOrphanedRun(row.id);
				if (
					!(await this.investigations.cancelPending(
						row.id,
						row.incidentId,
						why,
					))
				)
					asked.push(row.id);
			} else asked.push(row.id);
		}
		await this.untilEnded(asked);
		return live.length;
	}

	/** Ends at once these threads' commands and what their runs left running, by the trees they recorded (#1101 settle.cleanup). */
	async endProcesses(ids: readonly string[]): Promise<number> {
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
	 */
	async endThread(ids: readonly string[]): Promise<Ended> {
		return (await this.end(ids, false)) ?? NOTHING_ENDED;
	}

	/** With `onlyIdle`, nothing ends when any thread gained outstanding work since it was picked. */
	private async end(
		ids: readonly string[],
		onlyIdle: boolean,
	): Promise<Ended | null> {
		const list = [...ids];
		if (!list.length) return NOTHING_ENDED;
		const now = clock.date();
		const ended = await this.prisma.$transaction(async (tx) => {
			if (
				onlyIdle &&
				(await tx.investigation.count({
					where: {
						id: { in: list },
						OR: [...OUTSTANDING, { autoSettle: "never" }],
					},
				}))
			)
				return null;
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
			await tx.proposal.updateMany({
				where: { threadId: { in: list }, state: "open" },
				data: { state: "dismissed", decidedAt: now },
			});
			await tx.pendingAction.updateMany({
				where: { callerId: { in: list }, state: "pending" },
				data: { state: "cancelled", decidedAt: now },
			});
			await tx.treeAllowance.deleteMany({ where: { rootId: { in: list } } });
			return {
				wakes: wakes.count,
				watches: subs.length,
				crons: crons.length,
				cronNames: crons.map((c) => c.name).slice(0, 3),
			};
		});
		if (!ended) return null;
		const line = endedLine(ended);
		if (line)
			for (const id of list) {
				const row = await this.prisma.investigation.findUnique({
					where: { id },
					select: { updatedAt: true },
				});
				// Keeps `updatedAt`, which the settled test falls back on.
				await this.prisma.investigation.updateMany({
					where: { id },
					data: {
						endedNote: line,
						...(row ? { updatedAt: row.updatedAt } : {}),
					},
				});
				await recordWatchEvent(this.prisma, this.bus, id, {
					kind: "jobs_ended",
					text: line,
				}).catch(() => undefined);
			}
		const done = await this.prisma.investigation.findMany({
			where: { id: { in: list }, status: { notIn: LIVE } },
			select: { id: true, status: true },
		});
		for (const r of done)
			if (isWorkflowTerminal(r.status))
				await releaseSettledWorkspace(r.id).catch((e: unknown) =>
					this.logger.warn(`Kept ${r.id}'s workspace: ${String(e)}`),
				);
		return ended;
	}

	/** Teardowns whose Undo window closed; each re-checks that its thread is still settled. */
	async teardownDue(now: Date = clock.date()): Promise<void> {
		const due = await this.prisma.investigation.findMany({
			where: { teardownAt: { lte: now } },
			select: { id: true },
		});
		for (const { id } of due) {
			const still = await this.prisma.$transaction(async (tx) => {
				const row = await tx.investigation.findUnique({
					where: { id },
					select: {
						settledAt: true,
						lastActivityAt: true,
						updatedAt: true,
						teardownAt: true,
					},
				});
				if (!row?.teardownAt || row.teardownAt > now) return false;
				await tx.investigation.update({
					where: { id },
					data: { teardownAt: null, updatedAt: row.updatedAt },
				});
				// Undo or new activity unsettled it: nothing ends.
				return isSettled(row) ? row : null;
			});
			if (still)
				await this.endThread([id]).catch(async (e: unknown) => {
					this.logger.warn(`Teardown of ${id} failed: ${String(e)}`);
					// Due again, so the next pass retries; unless Undo unsettled it meanwhile.
					await this.prisma.investigation.updateMany({
						where: { id, teardownAt: null, settledAt: { not: null } },
						data: { teardownAt: still.teardownAt, updatedAt: still.updatedAt },
					});
				});
		}
	}

	/**
	 * "Settle quiet threads": a thread with no incident, quiet for the settings' days,
	 * ends what it holds at once, as no one is there to undo. Outstanding work keeps it.
	 */
	async autoSettle(now: Date = clock.date()): Promise<void> {
		const days = await this.settleAfterDays();
		const quiet = new Date(now.getTime() - days * DAY_MS);
		const candidates = await this.prisma.investigation.findMany({
			where: {
				incidentId: null,
				teardownAt: null,
				OR: [
					{ lastActivityAt: { lt: quiet } },
					{ lastActivityAt: null, updatedAt: { lt: quiet } },
				],
				cronJobs: { some: {} },
				autoSettle: "default",
				NOT: { OR: OUTSTANDING },
			},
			select: { id: true },
			take: 50,
		});
		for (const { id } of candidates) await this.end([id], true);
	}

	private async settleAfterDays(): Promise<number> {
		const row = await this.prisma.setting.findUnique({
			where: { key: THREAD_SETTINGS_KEY },
		});
		const v = safeParseJsonObject(row?.value ?? null)?.settleAfterDays;
		return typeof v === "number" && v >= 1 ? v : DEFAULT_SETTLE_AFTER_DAYS;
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
