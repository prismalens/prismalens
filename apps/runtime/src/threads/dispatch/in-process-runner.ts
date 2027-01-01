// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { briefAsChat, type ThreadJobData } from "@prismalens/wire";
import {
	createAskChannel,
	elicitationAccepts,
} from "../../agents/engine/index.js";
import { Logger } from "../../host/logger/index.js";
import type { JobRunner, RunningJob, RunSink } from "./dispatcher.js";
import type { ClaimedJob } from "./job-store.js";
import { SHUTDOWN_REASON } from "./run-abort.js";
import type { RunPorts } from "./run-ports.js";
import runThreadJob, { type ThreadResult } from "./thread-run.js";

const logger = new Logger({ context: "InProcessRunner" });

export function createInProcessRunner(ports: RunPorts): JobRunner {
	return (job: ClaimedJob, sink: RunSink): RunningJob => {
		// Parse BEFORE running. A malformed payload is a permanent fault.
		let payload: ThreadJobData;
		try {
			payload = briefAsChat(JSON.parse(job.payload)) as ThreadJobData;
		} catch (error) {
			throw new Error(
				`Job ${job.id} has an unparseable payload: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}

		const controller = new AbortController();
		/** Stops the run's turn for a Send now, once the run listens (#1334). */
		let interrupt: ((turnId: number) => boolean) | null = null;
		/** Tells the run that what waits has changed. */
		let lineChanged: (() => void) | null = null;
		let turnNow: number | null = null;
		const again = payload.again ?? payload.resume?.messageId;
		const queue = ports.queue?.({
			threadId: job.threadId,
			jobId: job.id,
			signal: controller.signal,
			...(again ? { again: { id: again, opens: !!payload.again } } : {}),
			onTurn: (turnId) => {
				turnNow = turnId;
			},
			onLine: (changed) => {
				lineChanged = changed;
				return () => {
					lineChanged = null;
				};
			},
			onInterrupt: (stop) => {
				interrupt = stop;
				return () => {
					interrupt = null;
				};
			},
		});
		/** The live session's per-sub-agent cancel, once the run registers it (#1025). */
		let stopSubagent: ((sessionId: string) => boolean) | null = null;
		// Every ask waits on the operator; the row shows it so the board, the band and a notification can (#673 w21).
		const asks = createAskChannel({
			onChange: (since) => {
				ports
					.markAwaitingApproval(job.threadId, since)
					.catch((e) => logger.warn("Could not record the waiting ask", e));
			},
		});

		// Idempotent: the run calls `streamDone` on every path it completes through,
		// but a thrown error or the sticky-cancel skip (returns without ever
		// conducting a run) would otherwise leave an SSE client waiting on a
		// producer that is gone — this guarantees exactly one close either way.
		let streamClosed = false;
		const closeStream = () => {
			if (streamClosed) return;
			streamClosed = true;
			sink.onStreamDone();
		};

		let finished = false;
		const done = runThreadJob(
			{
				id: job.id,
				threadId: job.threadId,
				attempts: job.attempts,
			},
			payload,
			{
				// Only a turn's end can carry a name; every other event leaves at once.
				emit: async (event) =>
					sink.onEvent(
						event.kind === "error"
							? await ports.signed(job.threadId, event).catch(() => event)
							: event,
					),
				streamDone: () => closeStream(),
				startedOn: (agent) => sink.onAgent(agent),
				signal: controller.signal,
				...(queue ? { queue } : {}),
				permission: asks.policy,
				asks: {
					elicit: (askId, ask, ctx) =>
						asks.hold(
							askId,
							{ kind: ask.kind, accepts: elicitationAccepts(ask) },
							ctx,
						),
				},
				subagents: {
					onCancel: (handler) => {
						stopSubagent = handler;
						return () => {
							if (stopSubagent === handler) stopSubagent = null;
						};
					},
				},
			},
			ports,
		)
			.finally(() => {
				finished = true;
				asks.close();
			})
			.then(
				(result: ThreadResult) => {
					closeStream();
					const outcome =
						result.errorType === "cancelled"
							? ("cancelled" as const)
							: result.success
								? ("succeeded" as const)
								: ("failed" as const);
					return { outcome, ...(result.error ? { error: result.error } : {}) };
				},
				(error: unknown) => {
					closeStream();
					const message =
						error instanceof Error ? error.message : String(error);
					return { outcome: "failed" as const, error: message };
				},
			);

		return {
			done,
			get working() {
				return (
					!finished && !controller.signal.aborted && asks.pending().length === 0
				);
			},
			cancel: () => controller.abort(),
			kill: () => controller.abort(SHUTDOWN_REASON),
			answer: (askId, answer) => asks.answer(askId, answer),
			interrupt: (turnId, byPerson) => {
				const asking = asks.pending().length > 0;
				const stopped =
					turnId !== undefined &&
					// Going now ends the open ask too, which only a person may do.
					(byPerson || !asking) &&
					(interrupt?.(turnId) ?? false);
				return { turnId: turnNow, stopped, asking };
			},
			lineChanged: () => lineChanged?.(),
			cancelSubagent: (sessionId) => stopSubagent?.(sessionId) ?? null,
		};
	};
}
