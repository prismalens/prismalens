// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How far each repository of a starting thread is, held in memory: it only matters while one starts. */
import type { ThreadRootState } from "@prismalens/contracts";

const starting = new Map<string, Map<string, ThreadRootState>>();

export function noteRoot(
	threadId: string,
	memberId: string,
	state: ThreadRootState,
): void {
	const roots = starting.get(threadId) ?? new Map<string, ThreadRootState>();
	roots.set(memberId, state);
	starting.set(threadId, roots);
}

export const rootProgress = (
	threadId: string,
): ReadonlyMap<string, ThreadRootState> | undefined => starting.get(threadId);

export function forgetRoots(threadId: string): void {
	starting.delete(threadId);
}
