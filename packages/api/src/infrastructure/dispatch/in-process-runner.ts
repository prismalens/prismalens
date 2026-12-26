// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import {
	AttachmentRefSchema,
	briefAsChat,
	type CanonicalEvent,
	type InvestigationJobData,
} from "@prismalens/contracts";
import {
	createAskChannel,
	createSteerChannel,
	elicitationAccepts,
	type SteerLine,
} from "@prismalens/engine";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import type { TurnTakes } from "../queue/run-queue.js";
import type { JobRunner, RunningJob, RunSink } from "./dispatcher.js";
import runInvestigationJob, {
	type InvestigationResult,
} from "./investigation-run.js";
import type { ClaimedJob } from "./job-store.js";
import { fromPerson } from "./message-origin.js";
import { SHUTDOWN_REASON } from "./run-abort.js";
import type { RunPorts } from "./run-ports.js";

const logger = new Logger({ context: "InProcessRunner" });

/** A run that ended before its agent listened says which messages it never read, as the engine does for a later end (#820). */
async function recordUnread(
	ports: RunPorts,
	sink: RunSink,
	id: string,
	lines: SteerLine[],
): Promise<void> {
	let seq = (await ports.lastEventSeq(id)) + 1;
	const events = lines.map(
		(line): CanonicalEvent => ({
			kind: "operator_message" as const,
			runId: id,
			branchId: "run",
			path: [],
			seq: seq++,
			ts: clock.date().toISOString(),
			text: line.text,
			...(line.origin ? { origin: line.origin } : {}),
			...(line.parts?.length ? { parts: line.parts } : {}),
			mode: "queue" as const,
			delivered: false,
			...(line.id ? { messageId: line.id } : {}),
			...(line.attachments?.length
				? {
						attachments: line.attachments.map((a) =>
							AttachmentRefSchema.parse(a),
						),
					}
				: {}),
			...(line.context?.quotes?.length ? { quotes: line.context.quotes } : {}),
			...(line.context?.references?.length
				? { references: line.context.references }
				: {}),
		}),
	);
	await ports.appendEvents(id, events);
	for (const event of events) sink.onEvent(event);
}

export function createInProcessRunner(ports: RunPorts): JobRunner {
	return (job: ClaimedJob, sink: RunSink): RunningJob => {
		// Parse BEFORE running. A malformed payload is a permanent fault.
		let payload: InvestigationJobData;
		try {
			payload = briefAsChat(JSON.parse(job.payload)) as InvestigationJobData;
		} catch (error) {
			throw new Error(
				`Job ${job.id} has an unparseable payload: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}

		const controller = new AbortController();
		const steer = createSteerChannel();
		/** Stops the run's turn for a Send now, once the run listens (#1334). */
		let interrupt: ((turnId: number) => boolean) | null = null;
		let turnNow: number | null = null;
		/** What the turn takes while it works, so a Send now needn't stop it. */
		let takes: TurnTakes = null;
		const again = payload.again ?? payload.resume?.messageId;
		const queue = ports.queue?.({
			threadId: job.investigationId,
			jobId: job.id,
			signal: controller.signal,
			...(again ? { again: { id: again, opens: !!payload.again } } : {}),
			onTurn: (turnId) => {
				turnNow = turnId;
			},
			onTakes: (now) => {
				takes = now;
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
					.markAwaitingApproval(job.investigationId, since)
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
		const done = runInvestigationJob(
			{
				id: job.id,
				investigationId: job.investigationId,
				attempts: job.attempts,
			},
			payload,
			{
				// Only a turn's end can carry a name; every other event leaves at once.
				emit: async (event) =>
					sink.onEvent(
						event.kind === "error"
							? await ports
									.signed(job.investigationId, event)
									.catch(() => event)
							: event,
					),
				streamDone: () => closeStream(),
				signal: controller.signal,
				steer: steer.port,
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
			.finally(async () => {
				finished = true;
				asks.close();
				const unread = steer.close();
				if (unread.length)
					await recordUnread(ports, sink, job.investigationId, unread).catch(
						(e) =>
							logger.warn("Could not record the messages a run never read", e),
					);
			})
			.then(
				(result: InvestigationResult) => {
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
			message: (said, mode, attachments, _kind, id, context) =>
				steer.send(
					said,
					// Going now ends the agent's step and its open ask, which only a person may answer.
					said.origin.kind !== "person" && asks.pending().length
						? "queue"
						: mode,
					attachments,
					id,
					context,
				),
			answer: (askId, answer) => {
				const result = asks.answer(askId, answer);
				// The run hands over a reason itself; only a sub-agent's refusal leaves it to the next message (#1024).
				if (result && result !== "invalid" && result.reason)
					steer.send(
						fromPerson(result.reason),
						"queue",
						undefined,
						randomUUID(),
					);
				return result;
			},
			interrupt: (turnId) => {
				const asking = asks.pending().length > 0;
				const stopped =
					turnId !== undefined && !asking && (interrupt?.(turnId) ?? false);
				return { turnId: turnNow, stopped, asking, takes };
			},
			change: (messageId, text) => steer.change(messageId, text),
			cancelSubagent: (sessionId) => stopSubagent?.(sessionId) ?? null,
		};
	};
}
