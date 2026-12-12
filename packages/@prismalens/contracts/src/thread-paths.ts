// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Named owners of the thread-record API paths, under `/api`, for callers that build a URL by hand
// (raw SSE, fixtures, scripts). No schema import, so a page bundles nothing else for it.
// `scripts/lib/thread-paths.mjs` mirrors these for plain Node scripts.

/** The thread-record collection: `GET` lists, `POST` creates. */
export const THREAD_RECORDS_PATH = "/investigations";

/** One thread's record routes; callers append `/status`, `/events`, `/stream` and the rest. */
export function threadPath(id: string): string {
	return `${THREAD_RECORDS_PATH}/${id}`;
}
