// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { JobAttachment } from "@prismalens/wire";

/**
 * The dispatch loop: one process runs every thread
 * in-process, so this loop needs no poll timer, no heartbeat, and no reclaim
 * sweep — there is exactly one writer and it never goes silent without the
 * whole process going down with it. `tick()` runs on `start()`, after every
 * enqueue, and after every settle, instead of on an interval.
 *
 * **Fairness is the person's own concurrency cap, when they set one, and nothing more.** No fairness key, no
 * weighted round-robin, no per-key policy in the claim query. `priority` orders
 * the claim and does not partition it.
 *
 * Nest is deliberately absent from this file: the loop is plain TypeScript over
 * injected collaborators so its concurrency behaviour can be tested directly.
 */

import { randomUUID } from "node:crypto";
import type {
	AskAnswer,
	CanonicalEvent,
	JobMessageContext,
} from "@prismalens/wire";
import type { AskResult, OutgoingMessage } from "../../agents/engine/index.js";
import * as clock from "../../host/clock.js";
import type { TurnTakes } from "../queue/run-queue.js";
import {
	type EventBus,
	type MessageState,
	type RelayMessage,
	type RunAskRequest,
	type RunCancelRequest,
	type RunInterruptRequest,
	type RunMessageRequest,
	type RunQueueRequest,
	type RunSubagentRequest,
	runAgentTopic,
	runAskTopic,
	runCancelTopic,
	runEventsTopic,
	runInterruptTopic,
	runMessageTopic,
	runQueueTopic,
	runSubagentTopic,
} from "./event-bus.js";
import {
	type ClaimedJob,
	type JobFields,
	type JobStore,
	turnIdOf,
} from "./job-store.js";

/** What a run reports back when it ends. */
export interface RunOutcome {
	outcome: "succeeded" | "failed" | "cancelled";
	error?: string;
}

/** The channels a running job writes to. */
export interface RunSink {
	onEvent(event: CanonicalEvent): void;
	onStreamDone(): void;
	onProgress(percent: number, message: string): void;
}

/** A run in progress. `cancel` asks nicely; `kill` does not ask. */
export interface RunningJob {
	readonly working?: boolean;
	readonly done: Promise<RunOutcome>;
	cancel(): void;
	kill(): void;
	/** Hand the run an operator message; null once it no longer listens. */
	message?(
		said: OutgoingMessage,
		mode: "queue" | "now",
		attachments?: JobAttachment[],
		id?: string,
		context?: JobMessageContext,
	): MessageState;
	/** The operator's answer to one of the run's asks (#673 w21, #1024); null when it no longer waits. */
	answer?(askId: string, answer: AskAnswer): AskResult | "invalid" | null;
	/** Stop one sub-agent the agent granted cancel for (#1025); null once the run no longer listens. */
	cancelSubagent?(sessionId: string): boolean | null;
	/** Ends that turn so a Send now goes next; nothing while a question is open or another turn runs (#1334). */
	interrupt?(turnId: number | undefined): {
		turnId: number | null;
		stopped: boolean;
		asking: boolean;
		takes: TurnTakes;
	};
	/** Edit or withdraw a queued message before it is claimed (#1024). */
	change?(
		messageId: string,
		text: string | null,
	): "edited" | "withdrawn" | null;
}

export type JobRunner = (job: ClaimedJob, sink: RunSink) => RunningJob;

/** The caps one pass claims under (#1334 L10): a total, and per agent where one is set. */
export interface DispatchLimits {
	total: number;
	perAgent: Partial<Record<string, number>>;
	/** The agent a job would start on; null when it can't be told, which no per-agent cap holds. */
	agentOf(job: JobFields): string | null | Promise<string | null>;
	/** The job as started on `agent`, so a default changed after the count can't move it. */
	pin?(job: ClaimedJob, agent: string): ClaimedJob;
}

export interface DispatcherOptions {
	/** The total cap when `limits` is absent; unset is no cap. */
	concurrency?: number;
	/** Read once per pass, so a changed setting applies to the next claim. */
	limits?: () => Promise<DispatchLimits>;
	/** Owner token for this loop's claims. Defaults to a per-process uuid. */
	owner?: string;
	/** False leaves the job queued. Asked for each one a pass would claim. */
	mayStart?: (job: JobFields) => Promise<boolean>;
	/** Called when a job is claimed, before it starts. */
	onClaim?: (job: ClaimedJob) => void;
	/** Awaited between a job's claim and its start: a thread's rewind finishes first (#1193). */
	beforeStart?: (job: ClaimedJob) => Promise<void>;
	/** Called once `turn()` answers for the thread. */
	onTurn?: (threadId: string) => void;
	/** Called when a job reaches a terminal state. */
	onSettled?: (job: ClaimedJob, outcome: RunOutcome) => void;
	log?: {
		info(message: string): void;
		warn(message: string): void;
		error(message: string, error?: unknown): void;
	};
}

/** How long a stop waits for the runs it killed to finish writing. */
export const STOP_SETTLE_MS = 5_000;

const NOOP_LOG = {
	info: () => {},
	warn: () => {},
	error: () => {},
};

export class Dispatcher {
	private readonly owner: string;
	/** By claim, as `agents` is: a run that lost its job may end after the thread's next one started. */
	private readonly inFlight = new Map<string, RunningJob>();
	/** Each in-flight job's end, by thread. */
	private readonly turns = new Map<string, Promise<void>>();
	/** Each in-flight job's agent, for the per-agent caps. */
	private readonly agents = new Map<string, string | null>();
	private readonly log: NonNullable<DispatcherOptions["log"]>;
	private ticking: Promise<void> | null = null;
	/** A tick asked for while one ran; it runs once that one ends, so no wake is lost (#981 OBJ-016). */
	private again = false;
	private stopped = false;
	/** Each run's terminal write and its onSettled, until both are done. */
	private readonly settles = new Set<Promise<void>>();
	/** Held: nothing is claimed, though the loop keeps its runs (#981 OBJ-013). */
	private held = false;
	/** Draining for an update install (#724): queued work waits for the restart. */
	private draining = false;

	constructor(
		private readonly store: JobStore,
		private readonly bus: EventBus,
		private readonly runner: JobRunner,
		private readonly options: DispatcherOptions,
	) {
		this.owner = options.owner ?? `dispatch-${process.pid}-${randomUUID()}`;
		this.log = options.log ?? NOOP_LOG;
	}

	/** True once {@link stop} ran: boot, not this process, owns what a run left. */
	get isStopped(): boolean {
		return this.stopped;
	}

	/** How many runs this loop currently owns. */
	get running(): number {
		return this.inFlight.size;
	}

	/** The end of the thread's running turn, or null with none running. */
	turn(threadId: string): Promise<void> | null {
		return this.turns.get(threadId) ?? null;
	}

	get working(): number {
		let count = 0;
		for (const run of this.inFlight.values())
			if (run.working !== false) count++;
		return count;
	}

	get ownerToken(): string {
		return this.owner;
	}

	start(): void {
		this.stopped = false;
		void this.tick();
	}

	hold(): void {
		this.held = true;
	}

	unhold(): void {
		this.held = false;
		void this.tick();
	}

	/** Separate from {@link hold}, so restoring admission never lifts a boot hold. */
	drain(on: boolean): void {
		this.draining = on;
		if (!on) void this.tick();
	}

	async stop(settleMs = STOP_SETTLE_MS): Promise<void> {
		this.stopped = true;
		const runs = [...this.inFlight.values()];
		for (const run of runs) run.kill();
		this.inFlight.clear();
		this.agents.clear();
		// A killed run still writes its last events; exiting first leaves them for the next boot to trip on (#981).
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			Promise.allSettled([...runs.map((r) => r.done), this.ticking]),
			new Promise((r) => {
				timer = clock.setTimeout(r, settleMs);
			}),
		]);
		clock.clearTimeout(timer);
		// A terminal write already under way, and its onSettled, finish whatever the timeout: the
		// job is terminal by then, and only that callback records the cut boot will not (#1334 L3).
		await Promise.allSettled([...this.settles]);
	}

	/**
	 * One pass of the loop. Safe to call directly; a call while one runs is folded into a
	 * single pass after it, so a slow tick cannot stack up and a wake is never dropped.
	 */
	async tick(): Promise<void> {
		if (this.stopped || this.held || this.draining) return;
		if (this.ticking) {
			this.again = true;
			return;
		}
		this.ticking = this.pass().finally(() => {
			this.ticking = null;
		});
		await this.ticking;
	}

	private async pass(): Promise<void> {
		do {
			this.again = false;
			// A failed claim still honours a wake that came in meanwhile (#981 OBJ-016).
			try {
				// THE CAP. Claim only what there is room to run.
				const limits = await this.readLimits();
				const slots = limits.total - this.inFlight.size;
				if (slots <= 0) break;

				const used = new Map<string, number>();
				for (const a of this.agents.values())
					if (a) used.set(a, (used.get(a) ?? 0) + 1);
				// Counted as each job is admitted, so one claim never takes more than an agent's room.
				const admit = async (job: JobFields): Promise<boolean> => {
					if ((await this.options.mayStart?.(job)) === false) return false;
					const agent = await limits.agentOf(job);
					const cap = agent ? limits.perAgent[agent] : undefined;
					if (!agent || cap === undefined) return true;
					const n = used.get(agent) ?? 0;
					if (n >= cap) return false;
					used.set(agent, n + 1);
					return true;
				};
				const claimed = await this.store.claim(
					this.owner,
					slots,
					undefined,
					admit,
				);
				// A claim that lands after stop() or a drain is handed back, never started (#981 OBJ-017).
				const handBack = async (jobs: ClaimedJob[]) => {
					for (const job of jobs)
						await this.store.release(job).catch(() => false);
				};
				if (this.stopped || this.draining) {
					await handBack(claimed);
					break;
				}
				let halted = false;
				for (const [i, job] of claimed.entries()) {
					await this.options.beforeStart?.(job).catch(() => {});
					const agent = await limits.agentOf(job);
					// A stop while it waited to start found no run to ask, and took the job.
					const held = await this.store.holds(job).catch(() => true);
					// stop() already snapshotted inFlight, so a run started now could never be killed.
					if (this.stopped || this.draining) {
						await handBack(claimed.slice(i));
						halted = true;
						break;
					}
					if (!held) continue;
					this.agents.set(job.claim, agent);
					this.startJob(agent && limits.pin ? limits.pin(job, agent) : job);
					if (!this.inFlight.has(job.claim)) this.agents.delete(job.claim);
				}
				if (halted) break;
			} catch (error) {
				this.log.error("Dispatch tick failed", error);
			}
		} while (this.again && !this.stopped);
	}

	private async readLimits(): Promise<DispatchLimits> {
		return (
			(await this.options.limits?.()) ?? {
				total: this.options.concurrency ?? Number.POSITIVE_INFINITY,
				perAgent: {},
				agentOf: () => null,
			}
		);
	}

	private startJob(job: ClaimedJob): void {
		this.options.onClaim?.(job);

		const eventsTopic = runEventsTopic(job.threadId);
		const sink: RunSink = {
			onEvent: (event) => {
				this.bus.publish<RelayMessage>(eventsTopic, { kind: "event", event });
			},
			onStreamDone: () => {
				this.bus.publish<RelayMessage>(eventsTopic, { kind: "done" });
			},
			onProgress: () => {
				// Progress is advisory; the durable record is what the UI reads back.
			},
		};

		let running: RunningJob;
		try {
			running = this.runner(job, sink);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.log.error(`Failed to start job ${job.id}`, error);
			void this.store
				.complete(job, "failed", message)
				.catch((e) =>
					this.log.error(`Failed to record job ${job.id} as failed`, e),
				);
			return;
		}

		this.inFlight.set(job.claim, running);
		const turn = running.done.then(
			() => {},
			() => {},
		);
		this.turns.set(job.threadId, turn);
		this.options.onTurn?.(job.threadId);

		// Cancel is out-of-band: the API publishes on the run's cancel topic and this
		// subscription forwards it to the run. The subscriber count IS the answer to
		// "did anyone hear it" — with no retention, zero receivers means nobody will act.
		const cancelSub = this.bus.subscribe<RunCancelRequest>(
			runCancelTopic(job.threadId),
			({ turn }) => {
				if (!turn || turn === turnIdOf(job.payload, job.threadId))
					running.cancel();
			},
		);
		// The agent the run actually resolved at start replaces the one counted at the claim.
		const agentSub = this.bus.subscribe<string>(
			runAgentTopic(job.threadId),
			(agent) => {
				if (this.inFlight.has(job.claim)) this.agents.set(job.claim, agent);
			},
		);
		const messageSub = this.bus.subscribe<RunMessageRequest>(
			runMessageTopic(job.threadId),
			(m) =>
				m.reply(
					running.message?.(m.said, m.mode, m.attachments, m.id, m.context) ??
						null,
				),
		);
		const askSub = this.bus.subscribe<RunAskRequest>(
			runAskTopic(job.threadId),
			(a) => a.reply(running.answer?.(a.askId, a.answer) ?? null),
		);
		const subagentSub = this.bus.subscribe<RunSubagentRequest>(
			runSubagentTopic(job.threadId),
			(r) => r.reply(running.cancelSubagent?.(r.sessionId) ?? null),
		);
		const interruptSub = this.bus.subscribe<RunInterruptRequest>(
			runInterruptTopic(job.threadId),
			(i) => {
				const state = running.interrupt?.(i.turnId);
				if (state) i.reply(state);
			},
		);
		const queueSub = this.bus.subscribe<RunQueueRequest>(
			runQueueTopic(job.threadId),
			(q) => q.reply(running.change?.(q.messageId, q.text) ?? null),
		);

		// onSettled follows the terminal write, so a listener never races the job row's end.
		const settled = running.done.then(async (outcome) => {
			// Closing: the job stays claimed for boot, which tells a cut from a Stop (#981).
			if (this.stopped) return outcome;
			const written = await this.store
				.complete(job, outcome.outcome, outcome.error)
				.catch((error) => {
					this.log.error(`Settling job ${job.id} failed`, error);
					return true;
				});
			if (!written) {
				this.log.warn(
					`Job ${job.id} finished but its claim was already gone; the terminal write was refused`,
				);
			}
			return outcome;
		});

		// From the run's end on, stop waits for its write and onSettled; a run that never
		// ends is never waited on (#1334 L3).
		void running.done.then(
			() => {
				const settling = settled
					.then((outcome) => this.options.onSettled?.(job, outcome))
					.catch((error) =>
						this.log.error(`onSettled for job ${job.id} failed`, error),
					)
					.finally(() => this.settles.delete(settling));
				this.settles.add(settling);
			},
			() => undefined,
		);

		void settled
			.catch((error) => this.log.error(`Settling job ${job.id} failed`, error))
			.finally(() => {
				cancelSub.unsubscribe();
				agentSub.unsubscribe();
				messageSub.unsubscribe();
				askSub.unsubscribe();
				subagentSub.unsubscribe();
				queueSub.unsubscribe();
				interruptSub.unsubscribe();
				this.inFlight.delete(job.claim);
				if (this.turns.get(job.threadId) === turn)
					this.turns.delete(job.threadId);
				this.agents.delete(job.claim);
				// A freed slot is worth claiming into immediately rather than waiting for
				// the next enqueue — but not from inside this callback's stack.
				setImmediate(() => void this.tick());
			});
	}
}
