// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import { statusWord } from "@/components/kit/Status";
import type { ListNode } from "@/lib/thread-list";
import { shownStatus } from "@/lib/thread-status";

let typed = "";
const heard = new Set<() => void>();
const hear = (f: () => void) => {
	heard.add(f);
	return () => heard.delete(f);
};

export function setListSearch(to: string) {
	typed = to;
	for (const f of heard) f();
}

/** What the sidebar's search holds: it filters the list in place, and stays while results are opened. */
export const useListSearch = () =>
	useSyncExternalStore(
		hear,
		() => typed,
		() => "",
	);

export const searchWords = (q: string) =>
	q.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Every word stands somewhere in what a row or its card says. */
export function matchesSearch(n: ListNode, words: readonly string[]): boolean {
	const t = n.thread;
	const text = [
		t.title,
		t.projectName,
		t.branch,
		t.pr && `#${t.pr.number}`,
		t.waitingAsk?.title,
		t.error,
		t.latestText,
		statusWord(shownStatus(t, n.info.status)),
	]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
	return words.every((w) => text.includes(w));
}
