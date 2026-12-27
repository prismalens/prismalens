// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import { type AnyHost, perHost, useHost } from "@/lib/host/session";

const store = perHost(() => {
	const errors = new Map<string, string>();
	const heard = new Set<() => void>();
	return {
		errors,
		heard,
		hear: (f: () => void) => {
			heard.add(f);
			return () => heard.delete(f);
		},
	};
});

export const setAskError = (
	host: AnyHost,
	askId: string,
	message: string | null,
) => {
	const { errors, heard } = store(host);
	if (message === null) errors.delete(askId);
	else errors.set(askId, message);
	for (const f of heard) f();
};

/**
 * Why the last answer to a request did not go through, wherever it is drawn. A card leaves
 * while its answer is on the way, so the one that comes back can't hold this itself.
 */
export function useAskError(askId: string | undefined): string | null {
	const { errors, hear } = store(useHost());
	const now = () => (askId ? errors.get(askId) : undefined) ?? null;
	return useSyncExternalStore(hear, now, () => null);
}
