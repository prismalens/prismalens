// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AskTime,
	anchorIdsOf,
	anchorRefOf,
	askTime,
	type CallEnd,
	type CallWork,
	type CanonicalEvent,
	comparePosition,
	eventFold,
	type FoldClass,
	type IndexAuthor,
	type IndexEntry,
	type IndexTurn,
	indexEntryOf,
	rowKey,
	type TurnDid,
	timesTurn,
	toolConnectionOf,
	turnAuthorOf,
	turnDid,
	workedSeconds,
	workOf,
} from "@prismalens/wire";

/** One stored event, light: enough to page, fold, index and count without its payload. */
export interface LightEntry {
	key: string;
	branchId: string;
	seq: number;
	ordinal: number;
	kind: string;
	ts: string | null;
	/** Whether it moves its turn's clock. */
	timed: boolean;
	/** Bytes of the stored JSON. */
	bytes: number;
	wait?: AskTime;
	/** The key of the event this one belongs beside; its own key when none. */
	anchor: string;
	/** Who opens a turn here, when the event starts one. */
	boundary: IndexAuthor | null;
	entry: IndexEntry | null;
	/** Tool calls the event opens, and whether it is a failed result. */
	steps: number;
	failed: boolean;
	/** The PrismaLens tool this event calls, for a folded turn's own half of its summary (#1101 cat 9.1). */
	pl: string | null;
	/** What its calls do and how its result ended, for a folded turn's row (`turnDid`). */
	calls: CallWork[];
	ended?: CallEnd;
	/** An approval and its call, or the approval it refuses: a refused call did nothing. */
	asks?: { askId: string; callId: string };
	refused?: string;
	approved?: string;
	toolConnection?: ReturnType<typeof toolConnectionOf>;
	/** A turn's end the transcript reads as the run's standing (stop, error). */
	end: boolean;
	/** Ids of the messages it sends, queues or withdraws, its own first. */
	messages?: string[];
	/** The main agent wrote prose here. */
	prose: boolean;
	/** What the entry is for, so what a finished turn's fold hides (`EVENT_FOLD`, #1101 cat 12). */
	fold: FoldClass;
}

export interface Turn {
	/** Index of the first entry, by position. */
	start: number;
	/** Index past the last entry. */
	end: number;
	summary: IndexTurn;
	did: TurnDid | null;
}

/** A thread's light projection at one `(gen, revision)`. */
export interface Projection {
	gen: number;
	revision: number;
	lost: number;
	entries: LightEntry[];
	/** key → index in `entries`. */
	at: Map<string, number>;
	/** Entry index → index of its anchor. */
	anchorAt: Int32Array;
	/** Anchor index → entries anchored to it that sit elsewhere. */
	dependents: Map<number, number[]>;
	/** Entry index → turn index. */
	turnOf: Int32Array;
	turns: Turn[];
	/** Running totals before each entry index: steps, ends, operator messages, any prose. */
	stepsBefore: Int32Array;
	endsBefore: Int32Array;
	operatorsBefore: Int32Array;
	proseBefore: Int32Array;
}

/** The light entry of one stored row; `event` is already parsed. */
export function lightEntry(
	row: { seq: number; branchId: string; ordinal: number; bytes: number },
	event: CanonicalEvent,
): LightEntry {
	const key = rowKey(row.branchId, row.seq);
	const ref = anchorRefOf(event);
	const work = workOf(event);
	const prose =
		event.kind === "agent_step" &&
		event.path.length === 0 &&
		event.text.trim().length > 0;
	return {
		key,
		branchId: row.branchId,
		seq: row.seq,
		ordinal: row.ordinal,
		kind: event.kind,
		ts: "ts" in event ? event.ts : null,
		timed: timesTurn(event),
		bytes: row.bytes,
		wait: askTime(event),
		// Resolved against the opener map once every entry is known.
		anchor: ref ? `${ref.kind}#${ref.id}` : key,
		boundary: turnAuthorOf(event),
		entry: indexEntryOf(event),
		steps:
			event.kind === "agent_step"
				? event.path.length === 0
					? event.toolCalls.length
					: 0
				: event.kind === "harness_tool_call"
					? 1
					: 0,
		failed: event.kind === "tool_result" && !event.result.ok,
		toolConnection: toolConnectionOf(event),
		pl: event.kind === "harness_tool_call" ? event.name : null,
		calls: work.calls,
		...(work.end ? { ended: work.end } : {}),
		...(work.asks ? { asks: work.asks } : {}),
		...(work.refused ? { refused: work.refused } : {}),
		...(work.approved ? { approved: work.approved } : {}),
		end: event.kind === "error",
		...((event.kind === "operator_message" ||
			event.kind === "message_queued" ||
			event.kind === "message_withdrawn") &&
		event.messageId
			? {
					messages: [
						event.messageId,
						...("delivers" in event ? (event.delivers ?? []) : []),
					],
				}
			: {}),
		prose,
		fold: eventFold(event),
	};
}

/** The ids each entry opens, kept so a later row's anchor resolves to it. */
export function openerIds(event: CanonicalEvent): string[] {
	return anchorIdsOf(event).map((a) => `${a.kind}#${a.id}`);
}

/**
 * Index the light entries: order, anchors, turns and running totals. O(n) over light
 * data, so a new revision recomputes it whole rather than patching earlier turns (#1101).
 */
export function buildProjection(
	gen: number,
	revision: number,
	lost: number,
	unsorted: LightEntry[],
	openers: Map<string, string>,
): Projection {
	const entries = [...unsorted].sort(comparePosition);
	const n = entries.length;
	const at = new Map<string, number>();
	entries.forEach((e, i) => {
		at.set(e.key, i);
	});

	const anchorAt = new Int32Array(n);
	const dependents = new Map<number, number[]>();
	for (let i = 0; i < n; i++) {
		const e = entries[i] as LightEntry;
		let a = i;
		if (e.anchor !== e.key) {
			const opener = openers.get(e.anchor);
			const j = opener === undefined ? undefined : at.get(opener);
			// Only an earlier opener anchors: a result before its call stays where it is.
			if (j !== undefined && j < i) a = j;
		}
		anchorAt[i] = a;
		if (a !== i) {
			const list = dependents.get(a);
			if (list) list.push(i);
			else dependents.set(a, [i]);
		}
	}

	const turnOf = new Int32Array(n);
	const turns: Turn[] = [];
	for (let i = 0; i < n; i++) {
		const e = entries[i] as LightEntry;
		if (i === 0 || e.boundary) {
			const last = turns[turns.length - 1];
			if (last) last.end = i;
			turns.push({
				start: i,
				end: n,
				summary: {
					key: e.key,
					author: e.boundary ?? "system",
					at: e.ts ?? "",
					steps: 0,
					failed: 0,
					seconds: null,
					events: 0,
				},
				did: null,
			});
		}
		turnOf[i] = turns.length - 1;
	}
	// Totals count each event in its anchor's turn, the turn it is drawn in.
	const waits = new Map<number, AskTime[]>();
	const calls: CallWork[][] = turns.map(() => []);
	const ended = new Map<string, CallEnd>();
	const askedFor = new Map<string, string>();
	const refused = new Set<string>();
	const approved = new Set<string>();
	const firstTs: (number | null)[] = turns.map(() => null);
	const lastTs: (number | null)[] = turns.map(() => null);
	for (let i = 0; i < n; i++) {
		const e = entries[i] as LightEntry;
		const t = turnOf[anchorAt[i] as number] as number;
		const s = (turns[t] as Turn).summary;
		if (e.wait) {
			const times = waits.get(t) ?? [];
			times.push(e.wait);
			waits.set(t, times);
		}
		s.steps += e.steps;
		calls[t]?.push(...e.calls);
		if (e.ended) ended.set(e.ended.id, e.ended);
		if (e.asks) askedFor.set(e.asks.askId, e.asks.callId);
		const no = e.refused && askedFor.get(e.refused);
		if (no) refused.add(no);
		const yes = e.approved && askedFor.get(e.approved);
		if (yes) approved.add(yes);
		// A refused call is said as refused, never as a failure.
		if (e.failed && !(e.ended && refused.has(e.ended.id))) s.failed += 1;
		s.events += 1;
		const ms = e.timed && e.ts ? Date.parse(e.ts) : Number.NaN;
		if (!Number.isNaN(ms)) {
			const f = firstTs[t];
			const l = lastTs[t];
			if (f === null || f === undefined || ms < f) firstTs[t] = ms;
			if (l === null || l === undefined || ms > l) lastTs[t] = ms;
		}
	}
	turns.forEach((t, i) => {
		t.did = turnDid(calls[i] ?? [], ended, refused, approved);
		const f = firstTs[i];
		const l = lastTs[i];
		if (f != null && l != null)
			t.summary.seconds = workedSeconds(f, l, waits.get(i));
	});

	const stepsBefore = new Int32Array(n + 1);
	const endsBefore = new Int32Array(n + 1);
	const operatorsBefore = new Int32Array(n + 1);
	const proseBefore = new Int32Array(n + 1);
	for (let i = 0; i < n; i++) {
		const e = entries[i] as LightEntry;
		stepsBefore[i + 1] = (stepsBefore[i] as number) + e.steps;
		endsBefore[i + 1] = (endsBefore[i] as number) + (e.end ? 1 : 0);
		operatorsBefore[i + 1] =
			(operatorsBefore[i] as number) + (e.kind === "operator_message" ? 1 : 0);
		proseBefore[i + 1] = (proseBefore[i] as number) + (e.prose ? 1 : 0);
	}

	return {
		gen,
		revision,
		lost,
		entries,
		at,
		anchorAt,
		dependents,
		turnOf,
		turns,
		stepsBefore,
		endsBefore,
		operatorsBefore,
		proseBefore,
	};
}
