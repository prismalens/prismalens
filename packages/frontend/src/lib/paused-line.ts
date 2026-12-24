// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadLine } from "@prismalens/contracts";
import { senderName } from "./sender";

export type LinePause = NonNullable<ThreadLine["paused"]>;

/**
 * Why a thread's messages are held, in one line. `failureShown`: the failure's own box is on
 * screen, so it isn't said twice. `jobs` are the scheduled jobs the same Stop paused.
 */
export function pausedWords(
	{ by, cause }: Pick<LinePause, "by" | "cause">,
	{ failureShown = false, jobs = 0 } = {},
): string {
	const also = jobs ? `, with ${jobs} ${jobs === 1 ? "job" : "jobs"}` : "";
	if (cause === "failed_run")
		return failureShown
			? `Paused${also}`
			: `Paused: the last run failed${also}`;
	switch (by.kind) {
		case "person":
			return `Paused when you stopped it${also}`;
		case "app":
			return `Paused by ${by.name || "a connected app"}${also}`;
		case "thread":
		case "child":
			return `Paused by ${by.name || "another thread"}${also}`;
		default:
			return `Paused by ${senderName({ text: "", origin: by })}${also}`;
	}
}
