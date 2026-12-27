// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	LIVE_WORKFLOW_STATUSES,
	type StoppedBy,
	StoppedBySchema,
} from "@prismalens/wire";
import { CANCELLED_MESSAGE } from "../../agents/engine/index.js";
import * as clock from "../../host/clock.js";
import type { Prisma } from "../../store/index.js";

/** What the conversation says of a stopped message its agent never took. */
export const STOPPED_QUEUED = "Stopped before the follow-up started.";
export const STOPPED_UNHELD = "Stopped; no run held the follow-up.";

const STOP_ENDS = new Set([CANCELLED_MESSAGE, STOPPED_QUEUED, STOPPED_UNHELD]);

/** Whether this error is the end a Stop gave a turn, not a failure on the way to it. */
export const isStopEnd = (message: string): boolean => STOP_ENDS.has(message);

/** Marks a live thread as asked to stop; a second stop keeps the first one's time and name. */
export async function markStop(
	tx: Prisma.TransactionClient,
	id: string,
	by: StoppedBy | null,
): Promise<void> {
	await tx.thread.updateMany({
		where: {
			id,
			stopRequestedAt: null,
			status: { in: [...LIVE_WORKFLOW_STATUSES] },
		},
		data: {
			stopRequestedAt: clock.date(),
			stoppedBy: by && JSON.stringify(by),
		},
	});
}

/** A stored `stoppedBy`; null for the user, and for one this version can't read. */
export function stoppedByOf(raw: string | null | undefined): StoppedBy | null {
	if (!raw) return null;
	try {
		return StoppedBySchema.safeParse(JSON.parse(raw)).data ?? null;
	} catch {
		return null;
	}
}
