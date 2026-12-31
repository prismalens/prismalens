// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";

const picks = new Map<string, readonly string[]>();
const heard = new Set<() => void>();
const NONE: readonly string[] = [];
const hear = (f: () => void) => {
	heard.add(f);
	return () => heard.delete(f);
};

export const setAskPicks = (askId: string, ids: readonly string[]) => {
	picks.set(askId, ids);
	for (const f of heard) f();
};

export const askPicks = (askId: string) => picks.get(askId) ?? NONE;

/** What is ticked on a request, the same wherever that request is drawn. */
export function useAskPicks(askId: string | undefined): readonly string[] {
	const now = () => (askId ? picks.get(askId) : undefined) ?? NONE;
	return useSyncExternalStore(hear, now, () => NONE);
}
