// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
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

type Tone = NonNullable<ThreadRow["pr"]>["tone"];

/** A PR's state in one word; the tones that judge an open PR are open. */
const PR_STATE: Record<Tone, string | null> = {
	ready: "open",
	open: "open",
	attention: "open",
	failing: "open",
	draft: "draft",
	merged: "merged",
	closed: "closed",
	unknown: null,
};

/** Every word stands in what a row or its card says, or starts a word for what only its marks show. */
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
	const marks = [
		t.pr && PR_STATE[t.pr.tone],
		...(t.startedBy?.via === "agent" ? ["agents", "started"] : []),
	];
	return words.every(
		(w) => text.includes(w) || marks.some((m) => m?.startsWith(w)),
	);
}
