// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The aside's bus, apart from its renderer, so a menu can prime an aside without loading markdown.

import type { Quote } from "@prismalens/contracts";
import type { QuoteChip } from "./composer/quote";

export type Listener = (question: string, quotes: Quote[]) => void;
/** The open page's overlay, per thread; `AsideHost` adds itself. */
export const listeners = new Map<string, Set<Listener>>();

/** The selection toolbar and `/btw` ask here; the page's overlay answers. */
export function askAside(
	threadId: string,
	question: string,
	quotes: Quote[] = [],
): boolean {
	const set = listeners.get(threadId);
	const q = question.trim();
	if (!set?.size || !q) return false;
	set.forEach((l) => {
		l(q, quotes);
	});
	return true;
}

type Primer = (quote?: QuoteChip) => void;
const primers = new Map<string, Set<Primer>>();

/** Threads primed before their page was open: its composer starts `/btw ` once it mounts. */
const pending = new Map<string, QuoteChip | undefined>();

/** Ask aside on a selection or from a thread menu: the page starts `/btw ` in its composer. */
export function primeAside(threadId: string, quote?: QuoteChip) {
	const set = primers.get(threadId);
	if (!set?.size) {
		pending.set(threadId, quote);
		return;
	}
	set.forEach((l) => {
		l(quote);
	});
}

export function onPrimeAside(threadId: string, l: Primer): () => void {
	const set = primers.get(threadId) ?? new Set<Primer>();
	set.add(l);
	primers.set(threadId, set);
	if (pending.has(threadId)) {
		const quote = pending.get(threadId);
		pending.delete(threadId);
		l(quote);
	}
	return () => {
		set.delete(l);
	};
}

/** `/btw <question>` from the composer: "" with no question typed yet, null for any other text. */
export function btwQuestion(text: string): string | null {
	const m = /^\/btw(?:\s+([\s\S]+))?$/i.exec(text.trim());
	return m && (m[1] ?? "");
}
