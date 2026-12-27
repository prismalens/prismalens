// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StoppedBy } from "@prismalens/contracts";

/** Who stopped a thread, in plain words; absent is the reader. */
export function stoppedWords(by?: StoppedBy): string {
	if (!by) return "Stopped by you";
	if (by.by === "app") return `Stopped by ${by.name}`;
	const title = by.title?.trim();
	return title
		? `Stopped by another thread, ${title}`
		: "Stopped by another thread";
}

/** An event keeps who stopped it but not whether they are still here; the thread's status knows. */
export const stillHere = (
	by: StoppedBy | undefined,
	status: StoppedBy | undefined,
): StoppedBy | undefined =>
	by && status?.by === by.by && status.id === by.id && status.gone
		? { ...by, gone: true }
		: by;
