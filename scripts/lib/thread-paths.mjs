// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The thread-record API paths, under `/api`, for plain Node scripts; mirrors
// `packages/@prismalens/contracts/src/thread-paths.ts`, which TypeScript callers import.

/** The thread-record collection: `GET` lists, `POST` creates. */
export const THREAD_RECORDS_PATH = "/investigations";

/** One thread's record routes; callers append `/status`, `/events`, `/stream` and the rest. */
export function threadPath(id) {
	return `${THREAD_RECORDS_PATH}/${id}`;
}
