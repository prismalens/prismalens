// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "@nestjs/common";
import type { MessageOrigin, StoppedBy } from "@prismalens/contracts";
import { CANCELLED_MESSAGE } from "@prismalens/engine";
import * as clock from "../../core/clock.js";
import type { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { STOPPED_QUEUED, STOPPED_UNHELD } from "./stopped-by.js";
import type { ThreadRunsService } from "./thread-runs.service.js";

const logger = new Logger("StopThread");

/** Long enough for a run that just took its job to start listening for a cancel. */
export const CANCEL_PUBLISH_RETRY_MS = 250;

/**
 * `asked`: its run heard the cancel and ends on its own. Otherwise nobody held the run and the
 * standing is written here; `row` is that write, null when a follow-up was put back or it was refused.
 * `missed`: the message meant has ended and the thread is at another, which goes on.
 */
export type Stopped =
	| { asked: true }
	| {
			asked: false;
			row: Awaited<ReturnType<ThreadRunsService["cancelPending"]>> | null;
			missed?: true;
	  };

/**
 * Stops a live thread: the Stop button and an agent's stop alike. `by` is the app or thread that stops
 * it, null for the user. `root` holds it to the message that was running when the stop was allowed.
 */
export async function stopThread(
	threadRuns: ThreadRunsService,
	dispatch: DispatchService,
	thread: { id: string; status: string },
	by: StoppedBy | null,
	root?: string,
): Promise<Stopped> {
	const { id } = thread;
	// A follow-up is put back, never cancelled as a first run. It is retried once: a row it
	// cannot reach stays live for boot to settle (#804 OBJ-031).
	const restore = (reason: string) =>
		dispatch
			.restoreFollowUp(id, reason, "stopped")
			.catch(() => dispatch.restoreFollowUp(id, reason, "stopped"));
	const held = await dispatch.holdLine(
		id,
		by ? heldBy(by) : { kind: "person" },
		{ by, ...(root === undefined ? {} : { root }) },
	);
	if (!held) return { asked: false, row: null, missed: true };
	const { turn } = held;
	// A stop ends what the agent asked for too: its own wakes and PR watches (#1024 spec B).
	await threadRuns.endAgentWakes(id);
	const ended = async (reason: string): Promise<Stopped> => {
		// A message sent since then has a turn of its own, which this stop never meant.
		if (!(await dispatch.isTurn(id, turn))) return { asked: false, row: null };
		return {
			asked: false,
			row: (await restore(reason))
				? null
				: await cancelFirstRun(threadRuns, id, by),
		};
	};
	if (
		thread.status === "pending" &&
		(await dispatch.cancelPendingJob(id, turn))
	) {
		if (by) await threadRuns.noteStopper(id, by);
		return ended(STOPPED_QUEUED);
	}
	// Past here a dispatcher may have claimed the job; the run that holds it writes the end.
	await threadRuns.markStopRequested(id, by, turn);
	let receivers = await dispatch.requestCancel(id, turn);
	for (let attempt = 0; receivers === 0 && attempt < 2; attempt++) {
		await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
		receivers = await dispatch.requestCancel(id, turn);
	}
	if (receivers) return { asked: true };
	// The job first: a row left `running` would read as failed after the next restart.
	await dispatch.cancelOrphanedRun(id, turn);
	return ended(STOPPED_UNHELD);
}

/** Whose hold it is on the thread's waiting messages. */
function heldBy(by: StoppedBy): MessageOrigin {
	const name = by.by === "app" ? by.name : by.title;
	return {
		kind: by.by,
		id: by.id,
		...(name ? { name: name.slice(0, 200) } : {}),
	};
}

/** The next message clears who stopped the thread, so the conversation keeps an app's or thread's name. */
async function cancelFirstRun(
	threadRuns: ThreadRunsService,
	id: string,
	by: StoppedBy | null,
): ReturnType<ThreadRunsService["cancelPending"]> {
	const ended = await threadRuns.cancelPending(id);
	if (!ended || !by) return ended;
	// The standing is written; a line that can't be is only logged.
	try {
		await threadRuns.appendEvents(id, [
			{
				kind: "error",
				runId: id,
				branchId: "run",
				path: [],
				ts: clock.date().toISOString(),
				seq: (await threadRuns.lastEventSeq(id)) + 1,
				message: CANCELLED_MESSAGE,
			},
		]);
	} catch (e) {
		logger.warn(
			`Could not record who stopped ${id} in the conversation: ${(e as Error).message}`,
		);
	}
	return ended;
}
