// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import { type AnyHost, perHost, useHost } from "@/lib/host/session";

const NONE: readonly string[] = [];
const store = perHost(() => {
	const picks = new Map<string, readonly string[]>();
	const heard = new Set<() => void>();
	return {
		picks,
		heard,
		hear: (f: () => void) => {
			heard.add(f);
			return () => heard.delete(f);
		},
	};
});

export const setAskPicks = (
	host: AnyHost,
	askId: string,
	ids: readonly string[],
) => {
	const { picks, heard } = store(host);
	picks.set(askId, ids);
	for (const f of heard) f();
};

export const askPicks = (host: AnyHost, askId: string) =>
	store(host).picks.get(askId) ?? NONE;

/** What is ticked on a request, the same wherever that request is drawn. */
export function useAskPicks(askId: string | undefined): readonly string[] {
	const { picks, hear } = store(useHost());
	const now = () => (askId ? picks.get(askId) : undefined) ?? NONE;
	return useSyncExternalStore(hear, now, () => NONE);
}
