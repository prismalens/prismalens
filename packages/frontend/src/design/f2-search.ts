// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";

/** The page Search was left from and what was typed: Back to that page brings the results back, once. */
export const leftSearch: { at: { key: string; query: string; tab: string; active: string } | null; /** The result to stand on when Search opens again. */ back: string | null } = { at: null, back: null };
/** This entry of the browser's history. */
export const historyKey = () => {
	const s = window.history.state as { __TSR_index?: number; key?: string; __TSR_key?: string } | null;
	return `${s?.__TSR_index ?? s?.__TSR_key ?? s?.key ?? ""}:${window.location.pathname}`;
};

/** What the sidebar's own search holds: it filters the list in place, and stays while results are opened. */
let words = "";
const tell = new Set<() => void>();
export const listSearch = {
	set: (to: string) => {
		words = to;
		for (const f of tell) f();
	},
};
export const useListSearch = () =>
	useSyncExternalStore(
		(f) => {
			tell.add(f);
			return () => tell.delete(f);
		},
		() => words,
		() => "",
	);
