// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../../core/clock.js";
import type { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import type { InvestigationsService } from "./investigations.service.js";

/** Long enough for a run that just took its job to start listening for a cancel. */
export const CANCEL_PUBLISH_RETRY_MS = 250;

/**
 * Stops a live thread, as the Stop button does. `asked`: its run heard the cancel and ends
 * on its own; `ended`: nobody held the run, so the thread's standing is written here.
 */
export async function stopThread(
	investigations: InvestigationsService,
	dispatch: DispatchService,
	thread: { id: string; status: string; incidentId: string | null },
): Promise<"asked" | "ended"> {
	const { id, incidentId } = thread;
	// A follow-up is put back, never cancelled as a first run. It is retried once: a row it
	// cannot reach stays live for boot to settle (#804 OBJ-031).
	const restore = (reason: string) =>
		dispatch
			.restoreFollowUp(id, reason, "stopped")
			.catch(() => dispatch.restoreFollowUp(id, reason, "stopped"));
	// A stop ends what the agent asked for too: its own wakes and PR watches (#1024 spec B).
	await investigations.endAgentWakes(id);
	if (thread.status === "pending" && (await dispatch.cancelPendingJob(id))) {
		if (!(await restore("Stopped before the follow-up started.")))
			await investigations.cancelPending(id, incidentId);
		return "ended";
	}
	// Past here a dispatcher may have claimed the job; the run that holds it writes the end.
	await investigations.markStopRequested(id);
	let receivers = await dispatch.requestCancel(id);
	for (let attempt = 0; receivers === 0 && attempt < 2; attempt++) {
		await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
		receivers = await dispatch.requestCancel(id);
	}
	if (receivers) return "asked";
	// The job first: a row left `running` would read as failed after the next restart.
	await dispatch.cancelOrphanedRun(id);
	if (!(await restore("Stopped; no run held the follow-up.")))
		await investigations.cancelPending(
			id,
			incidentId,
			"The investigation was cancelled; no run held it.",
		);
	return "ended";
}
