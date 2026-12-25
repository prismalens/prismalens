// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	CanonicalEventSchema,
	type CutField,
	eventFold,
} from "@prismalens/contracts";

/** A page's string leaves keep this many characters; the rest is read through `eventFull`. */
export const LEAF_CHARS = 2048;
/** A message's top-level `text` keeps this many characters before it is cut. */
export const MESSAGE_CHARS = 32 * 1024;
/**
 * A message from another thread shows its sender and 3 lines, so a page carries only
 * their head; the body loads when opened (`thread` fold class, #1101 cat 12 item 6).
 */
export const THREAD_MESSAGE_CHARS = 600;
/** A structured field (`args`, `input`) over this many bytes is left out whole. */
const OBJECT_BYTES = 8 * 1024;
/** An event still over this after its leaves are cut is cut harder, then stubbed (#1101 cat 12). */
export const EVENT_BYTES = 64 * 1024;

const STRUCTURED = new Set(["args", "input"]);

interface Opts {
	leaf: number;
	items: number | null;
	structured: boolean;
	/** The top-level `text` limit. */
	message: number;
}

function cutValue(
	value: unknown,
	path: string,
	cuts: CutField[],
	opts: Opts,
): unknown {
	if (typeof value === "string") {
		// A message's own words are what the reader came for: only a huge one is cut.
		const limit = path === "text" ? opts.message : opts.leaf;
		if (value.length <= limit) return value;
		cuts.push({ path, bytes: value.length });
		return value.slice(0, limit);
	}
	if (Array.isArray(value)) {
		const kept =
			opts.items !== null && value.length > opts.items
				? (cuts.push({ path, bytes: JSON.stringify(value).length }),
					value.slice(0, opts.items))
				: value;
		return kept.map((v, i) => cutValue(v, `${path}.${i}`, cuts, opts));
	}
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			const at = path ? `${path}.${k}` : k;
			if (opts.structured && STRUCTURED.has(k) && v && typeof v === "object") {
				const size = JSON.stringify(v).length;
				if (size > OBJECT_BYTES) {
					cuts.push({ path: at, bytes: size });
					out[k] = Array.isArray(v) ? [] : {};
					continue;
				}
			}
			out[k] = cutValue(v, at, cuts, opts);
		}
		return out;
	}
	return value;
}

function attempt(
	event: CanonicalEvent,
	opts: Opts,
): { event: CanonicalEvent; cut: CutField[] } | null {
	const cut: CutField[] = [];
	const next = cutValue(event, "", cut, opts);
	if (cut.length === 0) return { event, cut };
	// A cut must still be the event's shape; a field the schema bounds below is never cut.
	const parsed = CanonicalEventSchema.safeParse(next);
	return parsed.success ? { event: parsed.data, cut } : null;
}

/**
 * The event a page carries: leaves over {@link LEAF_CHARS} cut, then, while it is
 * over {@link EVENT_BYTES}, arrays cut to 50 and leaves to 256, then a stub. Every
 * cut is listed so the client never mistakes a preview for the record. An ask is never cut.
 */
export function cutForPage(event: CanonicalEvent): {
	event: CanonicalEvent;
	cut?: CutField[];
} {
	// The person approves what they read: a request is never a preview; its writer bounds it.
	if (event.kind === "permission_ask" || event.kind === "ask_opened")
		return { event };
	const message =
		eventFold(event) === "thread" ? THREAD_MESSAGE_CHARS : MESSAGE_CHARS;
	const tries: Opts[] = [
		{ leaf: LEAF_CHARS, items: null, structured: true, message },
		{ leaf: 256, items: 50, structured: true, message },
		{ leaf: 64, items: 0, structured: true, message },
	];
	let best: { event: CanonicalEvent; cut: CutField[] } | null = null;
	for (const opts of tries) {
		const got = attempt(event, opts);
		if (!got) continue;
		best = got;
		if (JSON.stringify(got.event).length <= EVENT_BYTES) break;
	}
	if (!best || best.cut.length === 0) return { event };
	const stubbed = JSON.stringify(best.event).length > EVENT_BYTES;
	return {
		event: best.event,
		cut: stubbed
			? [{ path: "*", bytes: JSON.stringify(event).length }]
			: best.cut,
	};
}
