// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageOrigin } from "@prismalens/contracts";
import * as clock from "../../core/clock.js";
import type { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import type { ThreadRunsService } from "./thread-runs.service.js";

/** Long enough for a run that just took its job to start listening for a cancel. */
export const CANCEL_PUBLISH_RETRY_MS = 250;

/**
 * `asked`: its run heard the cancel and ends on its own. Otherwise nobody held the run and the
 * standing is written here; `row` is that write, null when a follow-up was put back or it was refused.
 */
export type Stopped =
	| { asked: true }
	| {
			asked: false;
			row: Awaited<ReturnType<ThreadRunsService["cancelPending"]>> | null;
	  };

/** Stops a live thread: the Stop button and an agent's stop alike. */
export async function stopThread(
	threadRuns: ThreadRunsService,
	dispatch: DispatchService,
	thread: { id: string; status: string },
	by: MessageOrigin,
): Promise<Stopped> {
	const { id } = thread;
	// A follow-up is put back, never cancelled as a first run. It is retried once: a row it
	// cannot reach stays live for boot to settle (#804 OBJ-031).
	const restore = (reason: string) =>
		dispatch
			.restoreFollowUp(id, reason, "stopped")
			.catch(() => dispatch.restoreFollowUp(id, reason, "stopped"));
	// A stop ends what the agent asked for too: its own wakes and PR watches (#1024 spec B).
	await threadRuns.endAgentWakes(id);
	await dispatch.holdLine(id, by, true);
	const ended = async (reason: string): Promise<Stopped> => ({
		asked: false,
		row: (await restore(reason)) ? null : await threadRuns.cancelPending(id),
	});
	if (thread.status === "pending" && (await dispatch.cancelPendingJob(id)))
		return ended("Stopped before the follow-up started.");
	// Past here a dispatcher may have claimed the job; the run that holds it writes the end.
	await threadRuns.markStopRequested(id);
	let receivers = await dispatch.requestCancel(id);
	for (let attempt = 0; receivers === 0 && attempt < 2; attempt++) {
		await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
		receivers = await dispatch.requestCancel(id);
	}
	if (receivers) return { asked: true };
	// The job first: a row left `running` would read as failed after the next restart.
	await dispatch.cancelOrphanedRun(id);
	return ended("Stopped; no run held the follow-up.");
}
