// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "@nestjs/common";
import type { MessageOrigin, StoppedBy } from "@prismalens/contracts";
import { CANCELLED_MESSAGE } from "@prismalens/engine";
import * as clock from "../../core/clock.js";
import type { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import type { InvestigationsService } from "./investigations.service.js";
import { STOPPED_QUEUED, STOPPED_UNHELD } from "./stopped-by.js";

const logger = new Logger("StopThread");

/** Long enough for a run that just took its job to start listening for a cancel. */
export const CANCEL_PUBLISH_RETRY_MS = 250;

/**
 * Stops a live thread, as the Stop button does. `asked`: its run heard the cancel and ends
 * on its own; `ended`: nobody held the run, so the thread's standing is written here. `by` is the
 * app or thread that stops it, null for the user.
 */
export async function stopThread(
	investigations: InvestigationsService,
	dispatch: DispatchService,
	thread: { id: string; status: string },
	by: StoppedBy | null,
): Promise<"asked" | "ended"> {
	const { id } = thread;
	// A follow-up is put back, never cancelled as a first run. It is retried once: a row it
	// cannot reach stays live for boot to settle (#804 OBJ-031).
	const restore = (reason: string) =>
		dispatch
			.restoreFollowUp(id, reason, "stopped")
			.catch(() => dispatch.restoreFollowUp(id, reason, "stopped"));
	// First, so nothing scheduled takes the thread up again while it stops.
	await investigations.pauseForStop(id, by ? pausedBy(by) : undefined);
	if (thread.status === "pending" && (await dispatch.cancelPendingJob(id))) {
		await investigations.noteStopper(id, by);
		if (!(await restore(STOPPED_QUEUED)))
			await cancelFirstRun(investigations, id, by);
		return "ended";
	}
	// Past here a dispatcher may have claimed the job; the run that holds it writes the end.
	await investigations.markStopRequested(id, by);
	let receivers = await dispatch.requestCancel(id);
	for (let attempt = 0; receivers === 0 && attempt < 2; attempt++) {
		await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
		receivers = await dispatch.requestCancel(id);
	}
	if (receivers) return "asked";
	// The job first: a row left `running` would read as failed after the next restart.
	await dispatch.cancelOrphanedRun(id);
	if (!(await restore(STOPPED_UNHELD)))
		await cancelFirstRun(investigations, id, by);
	return "ended";
}

/** Whose hold it is on the thread's waiting messages. */
const pausedBy = (by: StoppedBy): MessageOrigin => {
	const name = by.by === "app" ? by.name : by.title;
	return {
		kind: by.by,
		id: by.id,
		...(name ? { name: name.slice(0, 200) } : {}),
	};
};

/** The next message clears who stopped the thread, so the conversation keeps an app's or thread's name. */
async function cancelFirstRun(
	investigations: InvestigationsService,
	id: string,
	by: StoppedBy | null,
): Promise<void> {
	const ended = await investigations.cancelPending(id);
	if (!ended || !by) return;
	// The standing is written; a line that can't be is only logged.
	try {
		await investigations.appendEvents(id, [
			{
				kind: "error",
				runId: id,
				branchId: "run",
				path: [],
				ts: clock.date().toISOString(),
				seq: (await investigations.lastEventSeq(id)) + 1,
				message: CANCELLED_MESSAGE,
			},
		]);
	} catch (e) {
		logger.warn(
			`Could not record who stopped ${id} in the conversation: ${(e as Error).message}`,
		);
	}
}
