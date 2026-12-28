// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type StoppedBy, StoppedBySchema } from "@prismalens/wire";
import { CANCELLED_MESSAGE } from "../../agents/engine/index.js";

/** What the conversation says of a stopped message its agent never took. */
export const STOPPED_QUEUED = "Stopped before the follow-up started.";
export const STOPPED_UNHELD = "Stopped; no run held the follow-up.";

const STOP_ENDS = new Set([CANCELLED_MESSAGE, STOPPED_QUEUED, STOPPED_UNHELD]);

/** Whether this error is the end a Stop gave a turn, not a failure on the way to it. */
export const isStopEnd = (message: string): boolean => STOP_ENDS.has(message);

/** A stored `stoppedBy`; null for the user, and for one this version can't read. */
export function stoppedByOf(raw: string | null | undefined): StoppedBy | null {
	if (!raw) return null;
	try {
		return StoppedBySchema.safeParse(JSON.parse(raw)).data ?? null;
	} catch {
		return null;
	}
}
