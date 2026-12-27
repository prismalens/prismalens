// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readStored, storage, writeStored } from "@/hooks/use-persisted-state";
import { type AnyHost, hostSession } from "@/lib/host/session";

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

const keyOf = (host: AnyHost, askId: string) =>
	hostSession(host).key(PREFIX + askId);

export const readKept = (host: AnyHost, askId: string): Kept | null =>
	readStored<Kept | null>(keyOf(host, askId), null);

export const keep = (host: AnyHost, askId: string, part: Omit<Kept, "at">) =>
	writeStored(keyOf(host, askId), {
		...readKept(host, askId),
		...part,
		at: Date.now(),
	});

export const dropKept = (host: AnyHost, askId: string) =>
	writeStored(keyOf(host, askId), undefined);

/** Forgets the answers to requests that wait no longer: answered elsewhere, or withdrawn. */
export function pruneKept(host: AnyHost, waiting: ReadonlySet<string>) {
	const s = storage();
	if (!s) return;
	const prefix = keyOf(host, "");
	const kept = Array.from({ length: s.length }, (_, i) => s.key(i));
	for (const key of kept) {
		if (!key?.startsWith(prefix)) continue;
		const askId = key.slice(prefix.length);
		const at = readKept(host, askId)?.at ?? 0;
		if (!waiting.has(askId) && Date.now() - at > UNLISTED_MS)
			dropKept(host, askId);
	}
}
