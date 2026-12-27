// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import { type AnyHost, perHost, useHost } from "@/lib/host/session";
import { keep, readKept } from "./ask-kept";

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
	keep(host, askId, { picks: ids });
	for (const f of heard) f();
};

export const askPicks = (host: AnyHost, askId: string): readonly string[] => {
	const { picks } = store(host);
	const now = picks.get(askId) ?? readKept(host, askId)?.picks ?? NONE;
	picks.set(askId, now);
	return now;
};

/** What is ticked on a request, the same wherever that request is drawn. */
export function useAskPicks(askId: string | undefined): readonly string[] {
	const host = useHost();
	const { hear } = store(host);
	const now = () => (askId ? askPicks(host, askId) : NONE);
	return useSyncExternalStore(hear, now, () => NONE);
}
