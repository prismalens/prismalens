// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import {
	forwardRef,
	Inject,
	Injectable,
	Logger,
	type OnModuleInit,
	Optional,
} from "@nestjs/common";
import { HARNESS_IDS } from "@prismalens/config/harness";
import {
	type BlockedMode,
	type CanonicalEvent,
	COLD_RESUME_TOKENS,
	failureLine,
	isBlockedMode,
	isRetryMode,
	isWorkflowTerminal,
	PROVIDER_RETRY_ATTEMPTS,
	PrInboundEventsSchema,
	type RunFailure,
	RunFailureSchema,
	type ThreadSession,
	usageWindowState,
} from "@prismalens/contracts";
import type { OutgoingMessage, SteerLine } from "@prismalens/engine";
import { classifyFailure, parseReset, retryDelayMs } from "@prismalens/engine";
import * as clock from "../../core/clock.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	AppGone,
	CheckoutGone,
	DispatchService,
	FollowUpRefused,
	type FollowUpSession,
} from "../../infrastructure/dispatch/dispatch.service.js";
import {
	fromPerson,
	fromSystem,
} from "../../infrastructure/dispatch/message-origin.js";
import {
	followUpBlockedReason,
	InvestigationsService,
} from "../investigations/investigations.service.js";
import { raisesApp } from "../thread-tree/app-reach.js";
import { InboxService, wakeMessage, wakeSource } from "./inbox.service.js";
import {
	type AgentSessionFacts,
	compactCommandOf,
	IDLE_COMPACT_LEAD_MS,
	IDLE_COMPACT_PER_HOUR,
	type InterruptedTurn,
	interruptedTurn,
	lastTurnRan,
	limitResumeText,
	limitWakeAt,
	NO_TIME_ATTEMPTS,
	NO_TIME_RETRY_MS,
	registryFacts,
	resumeNoteFor,
	threadSession,
	usedOf,
} from "./session.js";
import { dropWake, isBuilt, turnEnded } from "./stop-pause.js";
import { type Wake, WakesService } from "./wakes.service.js";

/** A wake whose resume keeps being refused (a busy folder, a held checkout) gives up after this long. */
const REFUSED_FOR_MS = 24 * 60 * 60_000;
/** Due wakes are read this many at a time. */
const DUE_PAGE = 50;
/** A no-time limit that comes back within this long of its wake's resume counts as the next attempt. */
const RETRY_LINK_MS = 2 * NO_TIME_RETRY_MS;
/** This process: a wake queued into a run of another boot reads as never sent (#1179 D23). */
export const BOOT_ID = randomUUID();

const THREAD_FIELDS = {
	id: true,
	status: true,
	kind: true,
	harness: true,
	agentInstance: true,
	model: true,
	usage: true,
	workspace: true,
	endReason: true,
	error: true,
	lastActivityAt: true,
	updatedAt: true,
	completedAt: true,
	limitResetsAt: true,
	autoResume: true,
	settledAt: true,
	teardownAt: true,
	autoPause: true,
} as const;

type ThreadRow = {
	id: string;
	status: string;
	kind: string;
	harness: string | null;
	agentInstance: string | null;
	model: string | null;
	usage: string | null;
	workspace: string | null;
	endReason: string | null;
	error: string | null;
	lastActivityAt: Date | null;
	updatedAt: Date;
	completedAt: Date | null;
	limitResetsAt: Date | null;
	autoResume: boolean | null;
	settledAt: Date | null;
	teardownAt: Date | null;
	autoPause: string | null;
};

/**
 * A thread's session across pauses (#1024): a usage limit becomes a scheduled
 * resume of what the user already sent, idle compaction runs where it is on and
 * evidenced, and the cold-session choices reach the follow-up. Wakes fire from
 * the schedules loop's 30 s pass.
 */
@Injectable()
export class SessionLifecycleService implements OnModuleInit {
	private readonly logger = new Logger(SessionLifecycleService.name);
	/** Injectable for tests: an agent that qualifies for idle compaction exists in none of today's rows. */
	facts: (harness: string | null) => AgentSessionFacts | null = registryFacts;
	now: () => Date = () => clock.date();

	constructor(
		private readonly prisma: PrismaService,
		private readonly wakes: WakesService,
		private readonly dispatch: DispatchService,
		private readonly harness: HarnessService,
		@Inject(forwardRef(() => InvestigationsService))
		private readonly investigations: InvestigationsService,
		@Optional() private readonly inbox?: InboxService,
	) {}

	onModuleInit(): void {
		this.dispatch.providerStopped = (id) => this.limited(id);
		this.dispatch.onRunSettled(async (id, outcome) => {
			await this.onSettled(id, outcome);
			// Once a limit is on record, so it holds the line.
			await this.dispatch.wakeLine(id, {
				failed: outcome.outcome === "failed",
			});
		});
	}

	/** A run's job settled: a usage limit schedules its resume; any other end retires a pending one. */
	async onSettled(
		id: string,
		outcome: { outcome: string; error?: string },
	): Promise<void> {
		await turnEnded(this.prisma, id, outcome.outcome === "cancelled");
		const row = await this.thread(id);
		if (!row) return;
		// Only this turn's own error decides: the row may still hold an older limit's text.
		const failure =
			outcome.outcome === "failed" && outcome.error
				? await this.failureOf(id, outcome.error)
				: null;
		// The engine's message is the plain line; the agent's own words parse the reset.
		const text = failure?.raw ?? outcome.error ?? "";
		if (failure?.mode === "usage_limit")
			return this.recordLimit(row, text, failure);
		if (failure && isRetryMode(failure.mode))
			return this.recordRetry(row, text, failure);
		if (failure && isBlockedMode(failure.mode)) {
			await this.noteAccount(row, failure.mode);
			return this.recordBlocked(row, text, failure);
		}
		if (outcome.outcome === "succeeded") await this.noteAccount(row, null);
		await this.wakes.cancelKind(id, "limit");
		await this.wakes.retireStopped(id);
		await this.prisma.investigation.updateMany({
			where: { id },
			data: {
				limitResetsAt: null,
				...(row.endReason === "limited" || row.endReason === "blocked"
					? { endReason: null }
					: {}),
			},
		});
		if (outcome.outcome === "succeeded") await this.scheduleIdleCompact(row);
	}

	/** When the agent process that ran the thread's last turn opened, with the account it holds. */
	private async openedAt(id: string): Promise<Date | null> {
		const row = await this.prisma.investigationEvent.findFirst({
			where: {
				investigationId: id,
				event: { contains: '"kind":"session_opened"' },
			},
			orderBy: { seq: "desc" },
			select: { event: true },
		});
		return row ? new Date(JSON.parse(row.event).ts) : null;
	}

	/** What the default agent and model skip next time; never in the way of the run's own end. */
	private async noteAccount(
		row: ThreadRow,
		mode: BlockedMode | null,
	): Promise<void> {
		const harness = HARNESS_IDS.find((h) => h === row.harness);
		if (!harness) return;
		try {
			await this.harness.noteAccount(
				{
					harness,
					instance: row.agentInstance,
					model: row.model,
					openedAt: await this.openedAt(row.id),
				},
				mode,
			);
		} catch (e) {
			this.logger.warn(
				`Could not keep the account's state: ${(e as Error).message}`,
			);
		}
	}

	/**
	 * The turn's provider stop: the `failure` its last `error` event recorded, else
	 * its words classified (an error from before #1101, or one the engine did not see).
	 */
	private async failureOf(
		id: string,
		error: string,
	): Promise<RunFailure | null> {
		const last = await this.prisma.investigationEvent.findFirst({
			where: {
				foldedBy: null,
				investigationId: id,
				event: { contains: '"kind":"error"' },
			},
			orderBy: { seq: "desc" },
			select: { event: true },
		});
		try {
			const e = JSON.parse(last?.event ?? "null") as {
				message?: unknown;
				failure?: unknown;
			} | null;
			const recorded = RunFailureSchema.safeParse(e?.failure);
			if (e?.message === error && recorded.success) return recorded.data;
		} catch {
			// An unreadable event classifies by its words below.
		}
		return classifyFailure(error);
	}

	/**
	 * The reset of a usage window the agent reported full (#1101): Claude Code's
	 * `agent_quota`, when the limit's own words name no time.
	 */
	private async reportedReset(id: string, now: Date): Promise<Date | null> {
		// Folded rows count: a rewind hides conversation, not the account's usage window (#1193).
		const last = await this.prisma.investigationEvent.findFirst({
			where: {
				investigationId: id,
				event: { contains: '"kind":"agent_quota"' },
			},
			orderBy: { seq: "desc" },
			select: { event: true },
		});
		try {
			const q = JSON.parse(last?.event ?? "null") as {
				status?: unknown;
				usedPercent?: unknown;
				resetsAt?: unknown;
			} | null;
			const full = !!q && usageWindowState(q) === "full";
			const at = typeof q?.resetsAt === "string" ? new Date(q.resetsAt) : null;
			return full && at && at.getTime() > now.getTime() ? at : null;
		} catch {
			return null;
		}
	}

	/**
	 * A rate limit or a busy provider (#1101): the next try on the provider's
	 * `retry-after` or the backoff, counting the tries the turn made itself; past
	 * the fifth, it needs the user.
	 */
	async recordRetry(
		row: ThreadRow,
		text: string,
		failure: RunFailure,
	): Promise<void> {
		const now = this.now();
		const prev = await this.wakes.latest(row.id, "limit");
		const linked =
			prev?.state === "done" &&
			prev.payload.mode === failure.mode &&
			!!prev.doneAt &&
			now.getTime() - prev.doneAt.getTime() < RETRY_LINK_MS;
		const tried =
			(linked && prev ? prev.attempts - 1 : 0) + (failure.attempt ?? 1);
		const next = tried + 1;
		const gaveUp = next > PROVIDER_RETRY_ATTEMPTS;
		const at = gaveUp
			? null
			: new Date(now.getTime() + retryDelayMs(failure, next));
		await this.prisma.investigation.updateMany({
			where: { id: row.id },
			data: {
				limitResetsAt: null,
				...(row.status === "failed" ? { endReason: "limited" } : {}),
			},
		});
		await this.wakes.schedule(
			row.id,
			"limit",
			at ?? now,
			failure.mode === "overloaded" ? "provider busy" : "rate limit",
			{
				mode: failure.mode,
				maxAttempts: PROVIDER_RETRY_ATTEMPTS,
				...(gaveUp ? { gaveUp: true } : {}),
			},
			next,
		);
		const events: Array<Record<string, unknown>> = [
			{
				...this.stopWords(row, failure, text),
				kind: "usage_limit",
				resetsAt: null,
				mode: failure.mode,
			},
		];
		if (gaveUp || (await this.autoResumeOn(row)))
			events.push({
				kind: "resume_scheduled",
				at: at?.toISOString() ?? null,
				wakeKind: "limit",
				attempt: next,
				maxAttempts: PROVIDER_RETRY_ATTEMPTS,
				mode: failure.mode,
				...(gaveUp
					? { gaveUp: true }
					: { nextTry: { n: next, of: PROVIDER_RETRY_ATTEMPTS } }),
			});
		await this.say(row.id, events);
	}

	/** A stop event's words: the agent, the plain line every surface shows, and the agent's own text. */
	private stopWords(
		row: ThreadRow,
		failure: Pick<RunFailure, "mode" | "window">,
		raw: string,
	): { agent: string; text: string; raw?: string } {
		const agent = this.facts(row.harness)?.label ?? row.harness ?? "the agent";
		return {
			agent,
			text: failureLine(failure, agent),
			...(raw.trim() ? { raw: raw.slice(0, 500) } : {}),
		};
	}

	/**
	 * Out of credit, a rejected key or a spend cap (#1101 decision (a)): Blocked. No
	 * timer and no retry; the user's next message, or Try again, takes it up.
	 */
	async recordBlocked(
		row: ThreadRow,
		text: string,
		failure: RunFailure,
	): Promise<void> {
		const now = this.now();
		await this.prisma.investigation.updateMany({
			where: { id: row.id },
			data: {
				limitResetsAt: null,
				...(row.status === "failed" ? { endReason: "blocked" } : {}),
			},
		});
		await this.wakes.schedule(row.id, "limit", now, "provider blocked", {
			mode: failure.mode,
			blocked: true,
		});
		await this.say(row.id, [
			{
				...this.stopWords(row, failure, text),
				kind: "provider_blocked",
				mode: failure.mode,
			},
		]);
	}

	/**
	 * Retry now (#1101): a pending limit wake fires at once; a stop the user has
	 * fixed (Blocked, or retries spent) resumes the interrupted turn now, once.
	 */
	async retryNow(id: string): Promise<boolean> {
		const row = await this.thread(id);
		if (!row || !isWorkflowTerminal(row.status)) return false;
		const latest = await this.wakes.latest(id, "limit");
		const stopped =
			latest?.state === "skipped" &&
			(latest.payload.gaveUp === true || latest.payload.blocked === true);
		if (!latest || (latest.state !== "pending" && !stopped)) return false;
		const now = this.now();
		let wake: Wake | null = latest;
		if (stopped) {
			await this.wakes.schedule(
				id,
				"limit",
				now,
				"retry now",
				{
					...(typeof latest.payload.mode === "string"
						? { mode: latest.payload.mode }
						: {}),
					retryNow: true,
				},
				latest.attempts,
			);
			wake = await this.wakes.latest(id, "limit");
		}
		if (wake?.state !== "pending") return false;
		const due = wake;
		await this.fireLimit(due, row, now, true);
		// Only an admission marks the wake done; a refusal or a lost race leaves it otherwise.
		const after = await this.wakes.latest(id, "limit");
		return after?.id === due.id && after.state === "done";
	}

	/** Classify, extract, schedule: the agent's limit text, its reset, and the wake that resumes it. */
	async recordLimit(
		row: ThreadRow,
		text: string,
		failure?: RunFailure,
	): Promise<void> {
		const now = this.now();
		const resetsAt =
			parseReset(text, now, row.harness) ??
			retryAt(failure, now) ??
			(await this.reportedReset(row.id, now));
		const prev = await this.wakes.latest(row.id, "limit");
		const linked =
			!resetsAt &&
			prev?.state === "done" &&
			prev.payload.noTime === true &&
			!!prev.doneAt &&
			now.getTime() - prev.doneAt.getTime() < RETRY_LINK_MS;
		const attempts = linked && prev ? prev.attempts + 1 : 1;
		await this.prisma.investigation.updateMany({
			where: { id: row.id },
			data: {
				limitResetsAt: resetsAt,
				...(row.status === "failed" ? { endReason: "limited" } : {}),
			},
		});
		const facts = this.facts(row.harness);
		const at = limitWakeAt(resetsAt, attempts, now);
		const events: Array<Record<string, unknown>> = [
			{
				...this.stopWords(row, failure ?? { mode: "usage_limit" }, text),
				kind: "usage_limit",
				resetsAt: resetsAt?.toISOString() ?? null,
				mode: "usage_limit",
				...(failure?.window ? { window: failure.window } : {}),
			},
		];
		if (!at) {
			await this.wakes.schedule(
				row.id,
				"limit",
				now,
				"usage limit",
				{
					noTime: true,
					resetsAt: null,
					gaveUp: true,
					mode: "usage_limit",
					...(failure?.window ? { window: failure.window } : {}),
				},
				attempts,
			);
			events.push({
				kind: "resume_scheduled",
				at: null,
				wakeKind: "limit",
				attempt: attempts,
				gaveUp: true,
			});
		} else {
			await this.wakes.schedule(
				row.id,
				"limit",
				at,
				"usage limit",
				{
					noTime: !resetsAt,
					resetsAt: resetsAt?.toISOString() ?? null,
					mode: "usage_limit",
					...(failure?.window ? { window: failure.window } : {}),
				},
				attempts,
			);
			if (await this.autoResumeOn(row))
				events.push({
					kind: "resume_scheduled",
					at: at.toISOString(),
					wakeKind: "limit",
					attempt: attempts,
					// No reset is known: the wake is a try, said as one (#1101 cat 17 item 4).
					...(resetsAt
						? {}
						: {
								maxAttempts: NO_TIME_ATTEMPTS + 1,
								nextTry: { n: attempts + 1, of: NO_TIME_ATTEMPTS + 1 },
							}),
				});
		}
		await this.say(row.id, events);
	}

	/** One pass over the due wakes, oldest first. */
	async process(now: Date = this.now()): Promise<void> {
		// Paged: wakes that stay pending (auto-resume off, a refused resume) never hide later ones.
		let after: Wake | undefined;
		await this.dispatch.wakeLines();
		for (;;) {
			const page = await this.wakes.due(now, after, DUE_PAGE);
			for (const wake of page) {
				try {
					await this.fire(wake, now);
				} catch (e) {
					this.logger.warn(
						`Wake ${wake.id} (${wake.kind}) did not fire: ${(e as Error).message}`,
					);
				}
			}
			if (page.length < DUE_PAGE) return;
			after = page[page.length - 1];
		}
	}

	private async fire(due: Wake, now: Date): Promise<void> {
		let wake = due;
		const row = await this.thread(wake.investigationId);
		if (!row) {
			await this.wakes.finish(wake.id, "cancelled", undefined, this.now());
			return;
		}
		const running = !isWorkflowTerminal(row.status);
		const settled =
			row.settledAt !== null &&
			row.settledAt >= (row.lastActivityAt ?? row.updatedAt);
		// Inside a settle's Undo window nothing fires; the teardown ends it, or Undo keeps it.
		if (settled && row.teardownAt) return;
		if (wake.kind === "limit" || wake.kind === "idle_compact") {
			// Moot while the thread runs: the turn in flight is its own resume.
			if (running) {
				await this.wakes.finish(
					wake.id,
					"skipped",
					{
						...wake.payload,
						skipped: "running",
					},
					this.now(),
				);
				return;
			}
			if (wake.kind === "limit") return this.fireLimit(wake, row, now);
			return this.fireIdleCompact(wake, row, now);
		}
		if (wake.stoppedAt && !settled) return this.holdStopped(wake, now);
		const seen = await this.wakeSeen(row.id, wake.id);
		if (seen === "removed") return this.endRemoved(wake);
		// Settled with nothing since: its agent's wakes end. A stopped thread's wakes are held above.
		if (settled) {
			await this.wakes.finish(wake.id, "cancelled", undefined, this.now());
			await this.inbox?.failed(row.id, wake.id, {
				cause: "settled",
			});
			return;
		}
		// An agent's or a PR watch's wake is never dropped: a running thread gets it at its next pause.
		// Done only once the agent received it; a run that ends first leaves it to the resume below.
		if (seen === "delivered") {
			await this.wakes.finish(wake.id, "done", undefined, this.now());
			return;
		}
		// The thread's line holds it, or its agent has it now.
		if (await this.dispatch.inLine(wake.id)) return;
		wake = await this.arrived(wake, row);
		if (wake.kind === "pr_status" || wake.kind === "cron")
			return this.fireAutonomous(wake, row, now, running, seen);
		// Under a provider stop it waits for the stop's own resume, then reaches the live run.
		if (!running && (await this.limited(row.id))) return;
		if (running) {
			if (
				(seen === "missing" || seen === "lost") &&
				wake.payload.sentTo !== row.id
			) {
				const state = await this.dispatch.sendMessage(
					row.id,
					wakeMessage(wake),
					"queue",
					[],
					undefined,
					wake.id,
				);
				if (state === "queued" || state === "sent")
					await this.wakes.setPayload(wake.id, {
						...wake.payload,
						sentTo: row.id,
					});
			}
			return;
		}
		if (await this.endIfOff(wake, row)) return;
		if (await this.joined(wake, row)) return;
		await this.resume(wake, row, now, wakeMessage(wake), "chat", {}, "wake");
	}

	/** An idle thread whose line is paused or holds something: the wake waits in it too. */
	private joined(wake: Wake, row: ThreadRow): Promise<boolean> {
		return this.dispatch.waitInLine(row.id, wakeMessage(wake), wake.id);
	}

	/** Held by a Stop: it ends only if the agent already read it; one built from jobs or deliveries goes back to them. */
	private async holdStopped(wake: Wake, now: Date): Promise<void> {
		const seen = await this.wakeSeen(wake.investigationId, wake.id);
		if (seen === "delivered")
			await this.wakes.finish(wake.id, "done", undefined, now);
		else if (seen === "removed") await this.endRemoved(wake);
		else if (seen !== "queued" && isBuilt(wake.kind))
			await this.prisma.$transaction((tx) => dropWake(tx, wake.id, now));
	}

	/** The person pressed Resume: an idle thread goes on with its line. */
	async resumeLine(threadId: string): Promise<void> {
		await this.dispatch.wakeLine(threadId, { resumed: true });
	}

	/** Sends the thread's cron wake now instead of on the next beat. */
	async fireCron(threadId: string): Promise<void> {
		const wake = await this.wakes.latest(threadId, "cron");
		if (wake?.state === "pending") await this.fire(wake, this.now());
	}

	/** A cron wake waits for its thread's provider stop: its fires say so. */
	private async heldByProvider(wake: Wake): Promise<void> {
		if (wake.kind !== "cron" || !Array.isArray(wake.payload.jobs)) return;
		await this.prisma.cronFire.updateMany({
			where: {
				jobId: { in: (wake.payload.jobs as { id: string }[]).map((j) => j.id) },
				outcome: "waiting",
			},
			data: { outcome: "held", heldBy: "provider" },
		});
	}

	/** The person removed its message: that is the end of it, and what sends on a schedule goes on with its next time. */
	private async endRemoved(wake: Wake): Promise<void> {
		const recorded = await this.inbox?.failed(wake.investigationId, wake.id, {
			cause: "removed",
		});
		// Still pending, the next pass records it.
		if (recorded === false) return;
		await this.wakes.finish(
			wake.id,
			"skipped",
			{ ...wake.payload, skipped: "removed" },
			this.now(),
		);
	}

	/**
	 * A PR status batch or a cron fire (#1024 surface F): held while the thread is
	 * limited, then admitted with no daily ceiling (#1334 L10).
	 */
	private async fireAutonomous(
		wake: Wake,
		row: ThreadRow,
		now: Date,
		running: boolean,
		seen: WakeSeen,
	): Promise<void> {
		// A next-pause bundle waits for the thread's next run (#1179).
		if (!running && wake.payload.resume === false) return;
		// Already admitted into a running thread: it waits for delivery or the resume below.
		const admitted = typeof wake.payload.admittedAt === "string";
		if (!admitted && !running && (await this.limited(row.id)))
			return this.heldByProvider(wake);
		await this.withThreadLock(row.id, async () => {
			const fresh = await this.wakes.latest(row.id, wake.kind);
			// A Stop may have landed since the wake was read.
			if (fresh?.id !== wake.id || fresh.state !== "pending" || fresh.stoppedAt)
				return;
			// A rebuild under the lock may have left only next-pause members.
			if (!running && fresh.payload.resume === false) return;
			const at = now;
			// Lost with its run, or queued into a run of another boot: sent again (D23).
			const send =
				seen === "lost" ||
				(seen === "missing" &&
					(fresh.payload.sentTo !== row.id ||
						fresh.payload.admittedBoot !== BOOT_ID));
			if (running) {
				if (send) {
					// The text read under the lock: a rebuild may have rewritten it (OBJ-033).
					const state = await this.dispatch.sendMessage(
						row.id,
						wakeMessage(fresh),
						"queue",
						[],
						undefined,
						wake.id,
						undefined,
						fresh.payload.resume === false ? { waitForRun: true } : {},
					);
					if (state === "queued" || state === "sent")
						await this.wakes.setPayload(wake.id, {
							...fresh.payload,
							sentTo: row.id,
							admittedAt:
								typeof fresh.payload.admittedAt === "string"
									? fresh.payload.admittedAt
									: at.toISOString(),
							admittedBoot: BOOT_ID,
						});
				}
				return;
			}
			if (seen === "queued" || (await this.endIfOff(fresh, row))) return;
			if (await this.joined(fresh, row)) return;
			await this.resume(fresh, row, at, wakeMessage(fresh), "chat", {}, "wake");
		});
	}

	/** Under any provider stop, gave-up and Blocked included: no PR, cron or agent wake starts a retry. */
	private async limited(id: string): Promise<boolean> {
		if (this.inbox) return !!(await this.inbox.providerStop(id));
		const w = await this.wakes.latest(id, "limit");
		return (
			!!w &&
			(w.state === "pending" ||
				(w.state === "skipped" &&
					(w.payload.gaveUp === true || w.payload.blocked === true)))
		);
	}

	private readonly locks = new Map<string, Promise<void>>();

	/**
	 * One admission at a time per thread, so two never pass the ceiling together; the PR
	 * bundler and rebuild hold it too (#1179 D23). Not re-entrant: never call it from `fn`.
	 */
	async withThreadLock(id: string, fn: () => Promise<void>): Promise<void> {
		const prior = this.locks.get(id) ?? Promise.resolve();
		const next = prior.then(fn, fn);
		const settled = next.catch(() => undefined);
		this.locks.set(id, settled);
		try {
			await next;
		} finally {
			if (this.locks.get(id) === settled) this.locks.delete(id);
		}
	}

	private async fireLimit(
		due: Wake,
		row: ThreadRow,
		now: Date,
		/** The user's Retry now: auto-resume being off does not hold it. */
		asked = false,
	): Promise<void> {
		await this.withThreadLock(row.id, async () => {
			const wake = await this.wakes.pending(due.id);
			if (!wake || (!asked && wake.at > now)) return;
			await this.resumeLimit(wake, row, now, asked);
		});
	}

	private async resumeLimit(
		wake: Wake,
		row: ThreadRow,
		now: Date,
		asked: boolean,
	): Promise<void> {
		if (await this.endIfOff(wake, row)) return;
		// Off: the wake waits, so turning auto-resume back on still resumes at once.
		if (!asked && !(await this.autoResumeOn(row))) return;
		const draft =
			typeof wake.payload.message === "string"
				? wake.payload.message
				: undefined;
		const events = await this.investigations.allEvents(row.id);
		// The queue knows what the limit cut; a thread from before it has only its transcript.
		const cut = await this.dispatch.cutByLimit(row.id);
		const recorded = cut ? null : interruptedTurn(events);
		// Its last message's turn had ended, so the limit cut nothing and that one never goes again.
		const over =
			!!recorded && (await this.dispatch.cameFromQueue(recorded.delivers));
		const turn: InterruptedTurn | null = cut
			? {
					text: cut.text,
					parts: [{ text: cut.text, origin: cut.origin }],
					delivers: cut.id ? [cut.id] : [],
				}
			: over
				? null
				: recorded;
		if (over && !draft) {
			await this.wakes.finish(
				wake.id,
				"cancelled",
				{
					...wake.payload,
					skipped: "nothing cut",
					overSeq: events.at(-1)?.seq,
				},
				this.now(),
			);
			await this.prisma.investigation.updateMany({
				where: { id: row.id },
				data: { limitResetsAt: null, endReason: null },
			});
			return;
		}
		// A thread whose messages come from the queue keeps the rest waiting: each has its own turn.
		const queued = !!cut || over;
		// What reached the thread while it was stopped follows, oldest first; admitting it takes each (#1101).
		const inbox =
			(await this.inbox?.queuedTree(row.id, (m) =>
				raisesApp(this.prisma, m, row.id),
			)) ?? [];
		// One the cut turn left unread is queued again too; `turn` already carries its text.
		const waiting = queued
			? []
			: inbox.filter((m) => !turn?.delivers.includes(m.id));
		const mode = wake.payload.mode;
		// A Blocked first turn never ran: the message goes again as it was, with no note.
		const unread =
			isBlockedMode(typeof mode === "string" ? mode : null) &&
			!!turn &&
			!lastTurnRan(events);
		const said = limitResumeText(
			turn,
			draft,
			unread ? "" : resumeNoteFor(mode),
			waiting,
		);
		const kind = "chat" as const;
		// Unattended, a large context is compacted only by the agent's own command; never started fresh.
		const command = compactCommandOf(this.facts(row.harness));
		const session: FollowUpSession = {
			...(command && (usedOf(row.usage) ?? 0) >= (await this.threshold())
				? { compact: { command } }
				: {}),
			...(turn?.delivers.length || waiting.length
				? {
						delivers: [...(turn?.delivers ?? []), ...waiting.map((m) => m.id)],
					}
				: {}),
			...(!queued && inbox.length ? { claims: inbox.map((m) => m.id) } : {}),
			...(cut?.id ? { again: cut.id } : {}),
		};
		await this.resume(
			wake,
			row,
			now,
			said,
			kind,
			session,
			asked ? "retry" : "limit_reset",
			cut ?? undefined,
		);
	}

	private async fireIdleCompact(
		wake: Wake,
		row: ThreadRow,
		now: Date,
	): Promise<void> {
		const facts = this.facts(row.harness);
		const command = compactCommandOf(facts);
		const stale =
			wake.payload.lastActivityAt !== row.lastActivityAt?.toISOString();
		const why =
			row.settledAt !== null
				? "settled"
				: stale
					? "new activity"
					: !command || !facts || facts.compactsWhenIdle
						? "agent compacts itself or has no command"
						: !(await this.harness.getSettings()).compactIdle
							? "turned off"
							: (await this.wakes.firedSince(
										"idle_compact",
										new Date(now.getTime() - 60 * 60_000),
									)) >= IDLE_COMPACT_PER_HOUR
								? "rate cap"
								: null;
		if (why || !command) {
			await this.wakes.finish(
				wake.id,
				"skipped",
				{
					...wake.payload,
					skipped: why,
				},
				this.now(),
			);
			return;
		}
		await this.resume(
			wake,
			row,
			now,
			fromSystem(`/${command}`),
			"chat",
			{ compact: { command, only: true } },
			"idle_compact",
		);
	}

	/** An agent turned off never comes back on its own: end the wake now, not after a day of retries (#1171). */
	private async endIfOff(wake: Wake, row: ThreadRow): Promise<boolean> {
		const turnedOff = (await this.harness.getSettings()).off ?? [];
		if (
			!row.harness ||
			!turnedOff.some((id) => id === row.harness) ||
			process.env.PRISMALENS_HARNESS?.trim() === row.harness
		)
			return false;
		const off = `${this.facts(row.harness)?.label ?? row.harness} is off. Turn it on in Settings → Agents.`;
		await this.giveUp(wake, row, off);
		return true;
	}

	/** Ends a wake for good; Retry now still takes the turn up. */
	private async giveUp(wake: Wake, row: ThreadRow, why: string): Promise<void> {
		await this.wakes.finish(
			wake.id,
			"skipped",
			{ ...wake.payload, skipped: why, gaveUp: true },
			this.now(),
		);
		await this.inbox?.failed(row.id, wake.id, { cause: "refused" });
		await this.say(row.id, [
			{
				kind: "resume_scheduled",
				at: null,
				wakeKind: wake.kind,
				gaveUp: true,
			},
		]);
	}

	/** Reopens the thread through the follow-up admission; a refusal leaves the wake for the next pass. */
	private async resume(
		wake: Wake,
		row: ThreadRow,
		now: Date,
		said: OutgoingMessage,
		kind: "chat",
		session: FollowUpSession,
		reason: "limit_reset" | "retry" | "idle_compact" | "wake",
		/** The message `said` sends again: its files and quotes go with it. */
		cut?: SteerLine,
	): Promise<void> {
		if (await this.endIfOff(wake, row)) return;
		try {
			if (reason === "limit_reset")
				await this.dispatch.requireAppStillIn(row.id);
			// Recorded before the run is admitted, so its own events number after it.
			if (wake.payload.announced !== true) {
				await this.say(row.id, [{ kind: "resumed", reason }]);
				await this.wakes.setPayload(wake.id, {
					...wake.payload,
					announced: true,
				});
			}
			// The admission ends the wake in its own transaction: nothing after it can admit twice.
			await this.dispatch.resumeInvestigation(
				row.id,
				said,
				"queue",
				kind,
				// A note stands before the text, so an inline file's place in it no longer holds.
				(cut?.attachments ?? []).map(({ at: _at, ...file }) => file),
				{},
				cut?.context,
				{
					...session,
					wakeId: wake.id,
					wakeDoneAt: now,
					cause: reason === "limit_reset" ? "limit" : reason,
				},
			);
		} catch (e) {
			if (!(e instanceof FollowUpRefused)) throw e;
			if (e instanceof AppGone) {
				await this.giveUp(wake, row, e.message);
				return;
			}
			// A held lease or a busy folder clears; a checkout that is gone never does.
			if (
				e instanceof CheckoutGone ||
				now.getTime() - wake.at.getTime() >= REFUSED_FOR_MS
			) {
				await this.wakes.finish(
					wake.id,
					"skipped",
					{
						...wake.payload,
						skipped: e.message,
					},
					this.now(),
				);
				await this.inbox?.failed(row.id, wake.id, { cause: "refused" });
			}
		}
	}

	/** A message wake's first due pass records its arrival once, with why it waits. */
	private async arrived(wake: Wake, row: ThreadRow): Promise<Wake> {
		if (!this.inbox || wake.payload.inbound === true) return wake;
		let out = wake;
		// Read under the lock: a rebuild may have rewritten the bundle since `due()` (#1179 OBJ-033).
		await this.withThreadLock(row.id, async () => {
			// Cancelled since `due()`: its cancellation found no entry to close, so none is written.
			const stored = await this.prisma.threadWake.findUnique({
				where: { id: wake.id },
				select: { state: true },
			});
			if (stored?.state !== "pending") return;
			const latest = await this.wakes.latest(row.id, wake.kind);
			const cur =
				latest?.id === wake.id && latest.state === "pending" ? latest : wake;
			out = cur;
			if (!this.inbox || cur.payload.inbound === true) return;
			const prEvents = PrInboundEventsSchema.safeParse(cur.payload.prEvents);
			await this.inbox.arrived(row.id, {
				messageId: cur.id,
				source: wakeSource(cur.kind),
				arrivedAt: cur.at,
				text:
					typeof cur.payload.summary === "string"
						? cur.payload.summary
						: cur.reason,
				...(prEvents.success ? { prEvents: prEvents.data } : {}),
			});
			const payload = { ...cur.payload, inbound: true };
			await this.wakes.setPayload(cur.id, payload);
			out = { ...cur, payload };
		});
		return out;
	}

	/** After a finished turn: an idle compaction just before the agent's cache would expire, when on and evidenced. */
	async scheduleIdleCompact(row: ThreadRow): Promise<void> {
		const facts = this.facts(row.harness);
		const command = compactCommandOf(facts);
		const ttl = facts?.cacheTtlMinutes;
		if (!facts || facts.compactsWhenIdle || !command || ttl == null) return;
		if (!(await this.harness.getSettings()).compactIdle) return;
		if ((usedOf(row.usage) ?? 0) < (await this.threshold())) return;
		const fresh = await this.thread(row.id);
		const last = fresh?.lastActivityAt ?? this.now();
		await this.wakes.schedule(
			row.id,
			"idle_compact",
			new Date(last.getTime() + ttl * 60_000 - IDLE_COMPACT_LEAD_MS),
			"idle compaction",
			{ lastActivityAt: last.toISOString() },
		);
	}

	/** `POST /threads/{id}/compact`: the agent's own command, as a turn of its own. */
	async compact(id: string, instructions?: string): Promise<boolean> {
		const row = await this.thread(id);
		if (!row || !isWorkflowTerminal(row.status))
			throw new FollowUpRefused(
				"The thread is running; compact it once it pauses.",
			);
		const command = compactCommandOf(this.facts(row.harness));
		if (!command)
			throw new FollowUpRefused(
				`${this.facts(row.harness)?.label ?? "This agent"} has no compact command.`,
			);
		return this.dispatch.resumeInvestigation(
			id,
			fromPerson(`/${command}`),
			"queue",
			"chat",
			[],
			{},
			undefined,
			{
				compact: {
					command,
					...(instructions ? { instructions } : {}),
					only: true,
				},
				cause: "compact",
			},
		);
	}

	/** `PUT /threads/{id}/auto-resume`: `message` is set only by the user's own click. */
	async setAutoResume(
		id: string,
		on: boolean,
		message?: string | null,
	): Promise<void> {
		await this.prisma.investigation.updateMany({
			where: { id },
			data: { autoResume: on },
		});
		if (message === undefined) return;
		const wake = await this.wakes.latest(id, "limit");
		if (wake?.state !== "pending") return;
		const { message: _old, ...rest } = wake.payload;
		await this.wakes.setPayload(wake.id, message ? { ...rest, message } : rest);
	}

	/** The `session` the API returns for this thread. */
	async sessionOf(
		row: ThreadRow & { harness: string | null },
	): Promise<ThreadSession> {
		const settings = await this.harness.getSettings();
		const compacted = await this.prisma.investigationEvent.findFirst({
			where: {
				foldedBy: null,
				investigationId: row.id,
				event: { contains: '"kind":"compaction"' },
				AND: { event: { contains: '"phase":"completed"' } },
			},
			orderBy: { seq: "desc" },
			select: { event: true },
		});
		return threadSession(row, {
			now: this.now(),
			facts: this.facts(row.harness),
			resumeAfterLimit: settings.resumeAfterLimit !== false,
			limitWake: await this.wakes.latest(row.id, "limit"),
			maxAttempts: NO_TIME_ATTEMPTS,
			compaction: compactionOf(compacted?.event),
		});
	}

	private async autoResumeOn(row: ThreadRow): Promise<boolean> {
		if (row.autoResume !== null) return row.autoResume;
		return (await this.harness.getSettings()).resumeAfterLimit !== false;
	}

	private async threshold(): Promise<number> {
		return (
			(await this.harness.getSettings()).coldResumeTokens ?? COLD_RESUME_TOKENS
		);
	}

	/** How the record shows a wake's message, the thread's live or pending job counted (#1179 OBJ-032). */
	async wakeSeen(threadId: string, wakeId: string): Promise<WakeSeen> {
		if (await this.dispatch.removedFromLine(wakeId)) return "removed";
		const job = await this.prisma.job.findUnique({
			where: { investigationId: threadId },
			select: { status: true, payload: true },
		});
		const carried = new Set<string>();
		if (await this.dispatch.inLine(wakeId)) carried.add(wakeId);
		if (job && (job.status === "pending" || job.status === "running")) {
			try {
				const resume = (
					JSON.parse(job.payload) as {
						resume?: { messageId?: unknown; delivers?: unknown };
					}
				).resume;
				if (typeof resume?.messageId === "string")
					carried.add(resume.messageId);
				if (Array.isArray(resume?.delivers))
					for (const d of resume.delivers)
						if (typeof d === "string") carried.add(d);
			} catch {
				// An unreadable payload carries nothing.
			}
		}
		return seenAs(
			await this.investigations.allEvents(threadId, SEEN_KINDS),
			wakeId,
			carried,
		);
	}

	thread(id: string): Promise<ThreadRow | null> {
		return this.prisma.investigation.findUnique({
			where: { id },
			select: THREAD_FIELDS,
		});
	}

	/** PrismaLens's own lines in the thread's conversation, numbered after what is stored. */
	private async say(
		id: string,
		events: Array<Record<string, unknown>>,
	): Promise<void> {
		const seq = (await this.investigations.lastEventSeq(id)) + 1;
		const ts = this.now().toISOString();
		await this.investigations.appendEvents(
			id,
			events.map(
				(e, i) =>
					({
						...e,
						runId: id,
						branchId: "run",
						path: [],
						seq: seq + i,
						ts,
					}) as unknown as CanonicalEvent,
			),
		);
	}
}

/** A wait past this is no reset a provider gives, and may be no date at all. */
const LONGEST_WAIT_MS = 366 * 24 * 60 * 60_000;

/** When the stop said the provider can be asked again; null when it gave no usable time. */
function retryAt(failure: RunFailure | undefined, now: Date): Date | null {
	const at = failure?.retryAt
		? Date.parse(failure.retryAt)
		: now.getTime() + (failure?.retryAfterSeconds ?? 0) * 1000;
	const wait = at - now.getTime();
	return wait > 0 && wait <= LONGEST_WAIT_MS ? new Date(at) : null;
}

/** How the session was last compacted, from its newest completed compaction event. */
function compactionOf(raw: string | undefined): ThreadSession["compaction"] {
	if (!raw) return "none";
	try {
		const m = (JSON.parse(raw) as { method?: unknown }).method;
		return m === "agent_command" || m === "summary" ? m : "none";
	} catch {
		return "none";
	}
}

/** The only lines `seenAs` reads. */
const SEEN_KINDS = [
	"operator_message",
	"message_queued",
	"message_withdrawn",
] as const;

export type WakeSeen = "delivered" | "queued" | "lost" | "removed" | "missing";

/**
 * How the record shows a wake's message, following the lines that carry it (#1179 D23):
 * delivered; queued, not yet delivered; lost with a run that ended unread;
 * removed before the agent had it; or never sent.
 * An id a live or pending job names (`carried`) is queued: that job sends it.
 */
export function seenAs(
	events: readonly CanonicalEvent[],
	id: string,
	carried: ReadonlySet<string> = new Set(),
): WakeSeen {
	const ids = new Set([id]);
	let seen: Exclude<WakeSeen, "delivered"> = "missing";
	for (const e of events) {
		if (e.kind === "message_withdrawn" && ids.has(e.messageId))
			seen = "removed";
		if (e.kind !== "operator_message" && e.kind !== "message_queued") continue;
		const names =
			(!!e.messageId && ids.has(e.messageId)) ||
			!!e.delivers?.some((d) => ids.has(d));
		if (!names) continue;
		if (e.messageId) ids.add(e.messageId);
		if (e.kind === "operator_message") {
			if (e.delivered) return "delivered";
			seen = "lost";
		} else seen = "queued";
	}
	return [...ids].some((i) => carried.has(i)) ? "queued" : seen;
}
