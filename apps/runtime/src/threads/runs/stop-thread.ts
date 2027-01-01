// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isWorkflowLive,
	type MessageOrigin,
	type StoppedBy,
} from "@prismalens/wire";
import { CANCELLED_MESSAGE } from "../../agents/engine/index.js";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import type { DispatchService } from "../dispatch/dispatch.service.js";
import { STOPPED_QUEUED, STOPPED_UNHELD } from "./stopped-by.js";
import type { ThreadRunsService } from "./thread-runs.service.js";

const logger = new Logger("StopThread");

/** Long enough for a run that just took its job to start listening for a cancel. */
export const CANCEL_RETRY_MS = 250;

/**
 * `asked`: its run was told and ends on its own. Otherwise nobody held the run and the
 * standing is written here; `row` is that write, null when a follow-up was put back or it was refused.
 * `missed`: the message meant is over, and the thread with it or at another, which goes on.
 */
export type Stopped =
	| { asked: true }
	| {
			asked: false;
			row: Awaited<ReturnType<ThreadRunsService["cancelPending"]>> | null;
			missed?: "superseded" | "settled";
	  };

/**
 * Stops a live thread: the Stop button and an agent's stop alike. `by` is the app or thread that
 * stops it, null for the user. With `root` it stops only that message.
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
	const missed = async (): Promise<Stopped> => {
		const now = await threadRuns.findById(id);
		return {
			asked: false,
			row: null,
			missed: now && isWorkflowLive(now.status) ? "superseded" : "settled",
		};
	};
	const held = await dispatch.holdLine(
		id,
		by ? heldBy(by) : { kind: "person" },
		{ holdJobs: true, ...(root === undefined ? {} : { root }) },
	);
	if (!held) return missed();
	const ended = async (reason: string): Promise<Stopped> => {
		const row = (await restore(reason))
			? null
			: await cancelFirstRun(threadRuns, id, by);
		// No run settles here, so a Send now pressed meanwhile starts from this.
		await dispatch.wakeLine(id);
		return { asked: false, row };
	};
	if (thread.status === "pending" && (await dispatch.cancelPendingJob(id))) {
		if (by) await threadRuns.noteStopper(id, by);
		const stopped = await ended(STOPPED_QUEUED);
		// One made since the line was held; none can be once the end is written.
		await threadRuns.endWaits(id);
		return stopped;
	}
	// Past here a dispatcher may have claimed the job; the run that holds it writes the end.
	if (!(await threadRuns.markStopRequested(id, by, root, { endWaits: true })))
		return missed();
	// Nothing awaited since that check, so no later message has reached the agent.
	let told = dispatch.requestCancel(id);
	for (let attempt = 0; !told && attempt < 2; attempt++) {
		await clock.sleep(CANCEL_RETRY_MS);
		// A message sent since is another's.
		if (root !== undefined && (await dispatch.rootNow(id)) !== root)
			return missed();
		told = dispatch.requestCancel(id);
	}
	if (told) return { asked: true };
	// The job first: a row left `running` would read as failed after the next restart.
	await dispatch.cancelOrphanedRun(id);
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
