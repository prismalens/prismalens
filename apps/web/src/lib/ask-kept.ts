// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readStored, storage, writeStored } from "@/hooks/use-persisted-state";

/** The unsent answer to one request, as this browser keeps it over a reload. */
interface Kept {
	picks?: readonly string[];
	form?: unknown;
	values?: Record<string, string | number | boolean>;
	/** When it last changed. */
	at: number;
}

const PREFIX = "pl.ask.";
/** A list read just before a request opened doesn't name it yet. */
const UNLISTED_MS = 60_000;

export const readKept = (askId: string): Kept | null =>
	readStored<Kept | null>(PREFIX + askId, null);

export const keep = (askId: string, part: Omit<Kept, "at">) =>
	writeStored(PREFIX + askId, {
		...readKept(askId),
		...part,
		at: Date.now(),
	});

export const dropKept = (askId: string) =>
	writeStored(PREFIX + askId, undefined);

/** Forgets the answers to requests that wait no longer: answered elsewhere, or withdrawn. */
export function pruneKept(waiting: ReadonlySet<string>) {
	const s = storage();
	if (!s) return;
	const kept = Array.from({ length: s.length }, (_, i) => s.key(i));
	for (const key of kept) {
		if (!key?.startsWith(PREFIX)) continue;
		const askId = key.slice(PREFIX.length);
		const at = readKept(askId)?.at ?? 0;
		if (!waiting.has(askId) && Date.now() - at > UNLISTED_MS) dropKept(askId);
	}
}
