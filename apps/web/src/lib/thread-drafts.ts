// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";

/** The text in each open thread's box, by thread id. The composer owns the draft; this is what others read. */
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};

/** Says what the box of thread `id` holds now; empty once its page closes. */
export function putDraftText(id: string, text: string): void {
	if ((drafts.get(id) ?? "") === text) return;
	if (text) drafts.set(id, text);
	else drafts.delete(id);
	for (const l of listeners) l();
}

/** Only what calls this redraws as a person types. */
export function useDraftText(id: string | null): string {
	const read = () => (id && drafts.get(id)) || "";
	return useSyncExternalStore(subscribe, read, read);
}
