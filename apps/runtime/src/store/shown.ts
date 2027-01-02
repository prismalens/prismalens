// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Reads that return a list or a count: the ones a removed project's rows are kept out of. */
export const LIST_READS: ReadonlySet<string> = new Set([
	"findMany",
	"findFirst",
	"findFirstOrThrow",
	"count",
	"aggregate",
	"groupBy",
]);

/** Every operation of a model that writes nothing. */
export const READ_OPERATIONS: ReadonlySet<string> = new Set([
	...LIST_READS,
	"findUnique",
	"findUniqueOrThrow",
]);

const SHOWN_THREAD = {
	NOT: { repository: { is: { removedAt: { not: null } } } },
};
const BY_THREAD = { thread: { is: SHOWN_THREAD } };

/** What a removed project hides: the project, its threads and schedules, and what would start their turns. */
export const SHOWN: Readonly<Record<string, object>> = {
	Repository: { removedAt: null },
	Thread: SHOWN_THREAD,
	Schedule: SHOWN_THREAD,
	ThreadWake: BY_THREAD,
	CronJob: BY_THREAD,
	PrSubscription: BY_THREAD,
	AttentionEvent: BY_THREAD,
};
