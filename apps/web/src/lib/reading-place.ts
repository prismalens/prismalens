// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type AnyHost, perHost } from "@/lib/host/session";

/** The first row on screen, and how far its top sits from the top of the view. */
export interface ReadingPlace {
	key: string;
	/** The row itself: rows of one event share its key. */
	row: string;
	top: number;
	/** How far each opened row's own box was scrolled, by row. */
	inside?: Readonly<Record<string, number>>;
}

/** What a thread looked like when you left it: where you were, and what you had open. */
export interface ThreadView {
	/** Null at the end of the thread: it reopens at its end, or at its first unseen event. */
	place: ReadingPlace | null;
	folds: ReadonlyMap<string, boolean>;
	steps: ReadonlySet<number>;
}

const EMPTY: ThreadView = { place: null, folds: new Map(), steps: new Set() };
const KEPT = 50;
const kept = perHost(() => new Map<string, ThreadView>());

/** Kept while the app is open; a reload starts afresh. */
export function threadView(
	host: AnyHost,
	id: string | undefined,
): ThreadView {
	return (id && kept(host).get(id)) || EMPTY;
}

export function keepThreadView(
	host: AnyHost,
	id: string | undefined,
	part: Partial<ThreadView>,
): void {
	if (!id) return;
	const views = kept(host);
	const next = { ...threadView(host, id), ...part };
	views.delete(id);
	views.set(id, next);
	const oldest = views.keys().next().value;
	if (views.size > KEPT && oldest) views.delete(oldest);
}
