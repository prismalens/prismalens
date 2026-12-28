// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { type AnyHost, perHost, useHost } from "@/lib/host/session";

/** The text in each open thread's box, by thread id. The composer owns the draft; this is what others read. */
const drafts = perHost(() =>
	createStore<Readonly<Record<string, string>>>(() => ({})),
);

/** Says what the box of thread `id` holds now; empty once its page closes. */
export function putDraftText(host: AnyHost, id: string, text: string): void {
	drafts(host).setState((all) => {
		const { [id]: _, ...rest } = all;
		return text ? { ...rest, [id]: text } : rest;
	}, true);
}

/** Only what calls this redraws as a person types. */
export function useDraftText(id: string | null): string {
	return useStore(drafts(useHost()), (all) => (id && all[id]) || "");
}
