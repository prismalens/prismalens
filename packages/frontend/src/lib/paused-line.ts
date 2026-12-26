// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadLine } from "@prismalens/contracts";
import { senderName } from "./sender";

export type LinePause = NonNullable<ThreadLine["paused"]>;

/** What holds a thread's line, as the end of a sentence; null `held` is a hold not read yet. */
export function heldBecause(
	held: Pick<LinePause, "by" | "cause"> | null,
): string {
	if (!held) return "the thread was stopped";
	if (held.cause === "failed_run") return "the last run failed";
	const { by } = held;
	switch (by.kind) {
		case "person":
			return "you stopped the thread";
		case "app":
			return `${by.name || "a connected app"} stopped the thread`;
		case "thread":
		case "child":
			return `${by.name || "another thread"} stopped the thread`;
		default:
			return `${senderName({ text: "", origin: by })} stopped the thread`;
	}
}
