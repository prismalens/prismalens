// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HostApi } from "@/lib/host/host-api";
import { type AnyHost, hostSession, perHost } from "@/lib/host/session";

type Opened = Awaited<
	ReturnType<HostApi["client"]["threadRuns"]["openWindow"]>
>;
interface Landing {
	at?: string;
	position?: string;
}

/** A page that arrived before the view that reads it; past this it is stale and asked for again. */
const FRESH_MS = 30_000;
// `at` is when the page arrived; null while it is on its way, which is never stale (#1154).
const pages = perHost(
	() => new Map<string, { at: number | null; page: Promise<Opened> }>(),
);
const keyOf = (id: string, l: Landing) =>
	`${id}\0${l.at ?? ""}\0${l.position ?? ""}`;

/**
 * Starts a thread's first window page as soon as its route matches, beside the route's own
 * code and record, rather than after them (#1101 category 12: the transcript waited in series).
 */
export function prefetchWindow(
	host: AnyHost,
	id: string,
	landing: Landing,
): void {
	const early = pages(host);
	const key = keyOf(id, landing);
	if (early.has(key)) return;
	const page = hostSession(host).client.threadRuns.openWindow({
		id,
		fold: true,
		...landing,
	});
	const entry: { at: number | null; page: Promise<Opened> } = {
		at: null,
		page,
	};
	// A failed prefetch is asked for again by the view; never an unhandled rejection.
	page.then(
		() => {
			entry.at = Date.now();
		},
		() => early.delete(key),
	);
	early.set(key, entry);
}

/** The prefetched page for this open, once; null when there is none or it is stale. */
export function takeWindow(
	host: AnyHost,
	id: string,
	landing: Landing,
): Promise<Opened> | null {
	const early = pages(host);
	const key = keyOf(id, landing);
	const got = early.get(key);
	early.delete(key);
	return got && (got.at === null || Date.now() - got.at < FRESH_MS)
		? got.page
		: null;
}
