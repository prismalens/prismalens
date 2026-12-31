// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The part of a long thread's record this page holds (#1101 categories 12-14): a
 * contiguous display range of pages, the whole-thread index the rail draws, the
 * thread-wide state, and the stream cursor. Plain TypeScript so it is tested
 * without React; `useThreadWindow` drives it.
 */
import {
	anchorIdsOf,
	anchorRefOf,
	type CanonicalEvent,
	type CommitFrame,
	type CutField,
	compareKeys,
	type DoneFrame,
	eventKey,
	type FoldedTurn,
	type IndexEntry,
	indexEntryOf,
	type LiveText,
	type LiveTextLane,
	type OpenThread,
	type PageContext,
	type TextFrame,
	type ThreadIndex,
	type ThreadPage,
	type ThreadState,
	toolConnectionOf,
	turnAuthorOf,
} from "@prismalens/wire";
import { isAskEvent } from "./overlay";

export interface WindowItem {
	key: string;
	/** Commit position; null while the event is only provisional (sent live, not yet stored). */
	ordinal: number | null;
	event: CanonicalEvent;
	cut?: CutField[];
}

export type EdgeState = "idle" | "loading" | "error";
export type WindowChange = "replace" | "prepend" | "append" | "update";

export interface WindowSnapshot {
	v: 1;
	gen: number;
	through: number;
	index: ThreadIndex;
	items: WindowItem[];
	lo: string | null;
	hi: string | null;
	hasBefore: boolean;
	hasAfter: boolean;
	context: PageContext;
	folded: FoldedTurn[];
	state: ThreadState;
}

/** Events past the window's start the snapshot keeps: enough to read on, small enough for IndexedDB. */
export const SNAPSHOT_ITEMS = 300;
/** Events received past the last open, kept to overlay its state and to outlive the next read. */
const DELTA_MAX = 2_000;
/** While the reader follows a live tail, the window keeps this many events; older ones page back in (#1181). */
export const LIVE_KEEP = 400;
const LIVE_SLACK = 100;

/** The branch the main agent's events are on; its text tails take their place there. */
const TAIL_BRANCH = "run";

const NO_CONTEXT: PageContext = {
	stepsBefore: 0,
	endsBefore: 0,
	operatorsBefore: 0,
	agentBefore: false,
};

interface Received {
	event: CanonicalEvent;
	/** Null until its commit or ack. */
	ordinal: number | null;
	/** A reconnect dropped it before it was stored; a replay or a commit brings it back. */
	dropped?: boolean;
}

export class ThreadWindowStore {
	gen = -1;
	/** The resume cursor's ordinal: every committed event up to it has reached this page. */
	through = 0;
	lost = 0;
	private idx: ThreadIndex | null = null;
	/** The index was read since its last copy: the next upsert copies before it writes. */
	private idxShared = true;
	get index(): ThreadIndex | null {
		this.idxShared = true;
		return this.idx;
	}
	set index(v: ThreadIndex | null) {
		this.idx = v;
		this.idxShared = true;
	}
	items = new Map<string, WindowItem>();
	lo: string | null = null;
	hi: string | null = null;
	hasBefore = false;
	hasAfter = false;
	context: PageContext = NO_CONTEXT;
	folded = new Map<string, FoldedTurn>();
	state: ThreadState | null = null;
	private received = new Map<string, Received>();
	private receivedRead: readonly CanonicalEvent[] | null = null;
	/** The revision the last open covers: nothing at or below it stays in `received`. */
	private openedAt = 0;
	source: "none" | "cached" | "server" = "none";
	edges: { before: EdgeState; after: EdgeState } = {
		before: "idle",
		after: "idle",
	};
	/** Messages that arrived past the window or below the reader. */
	newCount = 0;
	/** Live events the run sent that the record never stored, counted at `done`. */
	unsaved = 0;
	change: WindowChange = "replace";
	/** Bumped on every change; React reads it through useSyncExternalStore. */
	version = 0;
	/** Set when an index refetch is owed: a commit started a turn. */
	indexStale = false;
	/** The reader is at the live tail: the window's head may drop. */
	following = true;
	/** The head dropped while following: earlier pages wait for the reader to ask. */
	trimmed = false;

	/** What the agent is still writing, by lane: shown past the window's end, never kept or counted. */
	private tails = new Map<LiveTextLane, LiveText>();
	private tailRead: { runId: string; events: CanonicalEvent[] } | null = null;
	/** The reader paused at the end and nothing was left out since: the tails still follow the window. */
	private pausedAtEnd = false;

	private openers = new Map<string, string>();
	private listeners = new Set<() => void>();

	subscribe = (fn: () => void): (() => void) => {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	};

	getVersion = (): number => this.version;

	/** What arrived since open. A new list per change: a paused window tells its readers only here. */
	get delta(): readonly CanonicalEvent[] {
		this.receivedRead ??= Array.from(this.received.values(), (r) => r.event);
		return this.receivedRead;
	}

	private emit(change: WindowChange): void {
		this.tailRead = null;
		this.change = change;
		this.version++;
		for (const fn of Array.from(this.listeners)) fn();
	}

	/** Display-ordered events of the window. */
	sorted(): WindowItem[] {
		this.order ??= Array.from(this.items.values()).sort((a, b) =>
			compareKeys(a.key, b.key),
		);
		return this.order;
	}
	/** The window in display order, kept until an item changes: sorting parses every key. */
	private order: WindowItem[] | null = null;

	/**
	 * The text being written as the events that will carry it, thinking first: each takes the
	 * seq its frame expects, moved past the window's last, so its row is the stored one's.
	 */
	tailEvents(runId: string): readonly CanonicalEvent[] {
		if (this.tailRead?.runId === runId) return this.tailRead.events;
		const events: CanonicalEvent[] = [];
		if (this.tails.size && (!this.hasAfter || this.pausedAtEnd)) {
			let seq = -1;
			for (const it of this.items.values())
				if (it.event.branchId === TAIL_BRANCH)
					seq = Math.max(seq, it.event.seq);
			for (const lane of ["thought", "text"] as const) {
				const tail = this.tails.get(lane);
				if (!tail) continue;
				seq = Math.max(seq + 1, tail.seq);
				const base = {
					runId,
					branchId: TAIL_BRANCH,
					path: [],
					seq,
					label: null,
					ts: tail.ts,
				};
				events.push(
					lane === "thought"
						? { kind: "thought", ...base, text: tail.text }
						: { kind: "agent_step", ...base, text: tail.text, toolCalls: [] },
				);
			}
		}
		this.tailRead = { runId, events };
		return events;
	}

	/** A lane's text so far, whole: it replaces what the lane showed. */
	applyText(frame: TextFrame): void {
		if (frame.gen !== this.gen) return;
		const { gen: _gen, ...text } = frame;
		if (text.text) this.tails.set(text.lane, text);
		else if (!this.tails.delete(text.lane)) return;
		this.emit("append");
	}

	/** A new stream sends each lane's text again; what the last one showed may be stale. */
	dropText(): void {
		if (!this.tails.size) return;
		this.tails.clear();
		this.emit("update");
	}

	/**
	 * The main agent's event that carries a lane's text arrived: the lane's tail is that event
	 * now. An event from before the frame, read late, has a seq below the frame's and is not it.
	 */
	private settle(event: CanonicalEvent): boolean {
		if (!this.tails.size || event.path.length) return false;
		const lane =
			event.kind === "thought"
				? "thought"
				: event.kind === "agent_step" && event.text
					? "text"
					: null;
		const tail = lane && this.tails.get(lane);
		return !!(lane && tail && event.seq >= tail.seq && this.tails.delete(lane));
	}

	/** Live rows a reconnect dropped, until a replay or a save resolves them; the rest count at `done`. */
	private droppedLive = new Set<string>();

	private remember(item: WindowItem): void {
		this.order = null;
		this.droppedLive.delete(item.key);
		this.items.set(item.key, item);
		for (const a of anchorIdsOf(item.event))
			this.openers.set(`${a.kind}#${a.id}`, item.key);
	}

	private clearWindow(): void {
		this.items = new Map();
		this.order = null;
		this.openers = new Map();
		this.folded = new Map();
	}

	private takePage(
		page: ThreadPage,
		mode: "replace" | "before" | "after",
	): void {
		if (page.gen !== this.gen && this.gen !== -1 && mode !== "replace") return;
		if (mode !== "after") this.trimmed = false;
		if (mode !== "before") this.pausedAtEnd = false;
		// A page can hold the event a missed stream never sent: its tail is that event.
		for (const it of page.items) this.settle(it.event);
		if (mode === "replace") {
			this.clearWindow();
			this.lo = page.lo;
			this.hi = page.hi;
			this.hasBefore = page.hasBefore;
			this.hasAfter = page.hasAfter;
			this.context = page.context;
		} else if (mode === "before") {
			if (page.lo) this.lo = page.lo;
			this.hasBefore = page.hasBefore;
			this.context = page.context;
		} else {
			if (page.hi) this.hi = page.hi;
			this.hasAfter = page.hasAfter;
		}
		for (const it of page.items)
			if (!this.items.has(it.key) || this.items.get(it.key)?.ordinal === null)
				this.remember({
					key: it.key,
					ordinal: it.ordinal,
					event: it.event,
					...(it.cut ? { cut: it.cut } : {}),
				});
		for (const f of page.folded) this.folded.set(f.turnKey, f);
	}

	/** What arrived that an answer read at `revision` does not hold. */
	private arrivedPast(revision: number): Received[] {
		return Array.from(this.received.values()).filter(
			(r) => !r.dropped && (r.ordinal === null || r.ordinal > revision),
		);
	}

	/** Puts an event in the window when it belongs there. */
	private place(
		key: string,
		event: CanonicalEvent,
		ordinal: number | null,
		carrier = false,
	): "in" | "after" | "out" {
		let where = this.belongs(key, event);
		// The event a shown tail becomes stays in a paused window; the first one left out ends that.
		if (where === "after" && carrier && this.pausedAtEnd) where = "in";
		if (where === "after") this.pausedAtEnd = false;
		if (where !== "in") return where;
		const had = this.items.get(key);
		this.remember({ key, ordinal: ordinal ?? had?.ordinal ?? null, event });
		if (!this.hi || compareKeys(key, this.hi) > 0) this.hi = key;
		if (!this.lo) this.lo = key;
		return where;
	}

	/** The first answer: index, a page at a position, thread-wide state and the cursor. */
	applyOpen(open: OpenThread): void {
		const later = open.gen === this.gen ? this.arrivedPast(open.revision) : [];
		if (open.gen !== this.gen) this.tails.clear();
		this.gen = open.gen;
		this.through = open.revision;
		this.index = open.index;
		this.lost = open.index.lost;
		this.droppedLive.clear();
		this.state = open.state;
		this.received = new Map();
		this.receivedRead = null;
		this.openedAt = open.revision;
		this.newCount = 0;
		this.source = "server";
		this.edges = { before: "idle", after: "idle" };
		this.takePage(open.page, "replace");
		for (const r of later) this.take(r.event, r.ordinal);
		this.emit("replace");
	}

	applyPage(page: ThreadPage, mode: "replace" | "before" | "after"): void {
		this.takePage(page, mode);
		if (page.gen === this.gen && mode !== "before")
			for (const r of this.arrivedPast(page.revision))
				this.place(eventKey(r.event), r.event, r.ordinal);
		if (mode !== "replace") this.edges = { ...this.edges, [mode]: "idle" };
		this.emit(
			mode === "before" ? "prepend" : mode === "after" ? "append" : "replace",
		);
	}

	setEdge(edge: "before" | "after", state: EdgeState): void {
		this.edges = { ...this.edges, [edge]: state };
		this.emit("update");
	}

	applyIndex(index: ThreadIndex): void {
		if (index.gen !== this.gen) return;
		this.index = index;
		for (const { event } of this.arrivedPast(index.revision)) {
			const entry = indexEntryOf(event);
			if (entry) this.upsertEntry(entry);
		}
		this.lost = index.lost;
		this.indexStale = false;
		this.emit("update");
	}

	/** A folded turn read whole: its work joins the window. */
	applyTurn(turnKey: string, page: ThreadPage): void {
		if (page.gen !== this.gen) return;
		for (const it of page.items)
			if (!this.items.has(it.key))
				this.remember({
					key: it.key,
					ordinal: it.ordinal,
					event: it.event,
					...(it.cut ? { cut: it.cut } : {}),
				});
		this.folded.delete(turnKey);
		this.emit("update");
	}

	/** One event read whole: its cut fields come back. */
	applyFull(key: string, event: CanonicalEvent): void {
		const it = this.items.get(key);
		if (!it) return;
		this.order = null;
		this.items.set(key, { key, ordinal: it.ordinal, event });
		this.emit("update");
	}

	/** Whether an incoming event belongs in the window: inside its range, past an open tail, or beside its anchor. */
	private belongs(key: string, event: CanonicalEvent): "in" | "after" | "out" {
		if (this.items.has(key)) return "in";
		const ref = anchorRefOf(event);
		if (ref && this.openers.has(`${ref.kind}#${ref.id}`)) return "in";
		if (!this.lo || !this.hi) return this.hasAfter ? "out" : "in";
		if (compareKeys(key, this.lo) < 0) return "out";
		if (compareKeys(key, this.hi) <= 0) return "in";
		return this.hasAfter ? "after" : "in";
	}

	private take(
		event: CanonicalEvent,
		ordinal: number | null,
	): "in" | "after" | "out" {
		const key = eventKey(event);
		const carrier = this.settle(event);
		const entry = indexEntryOf(event);
		if (entry) this.upsertEntry(entry);
		if (turnAuthorOf(event)) this.indexStale = true;
		const connection = toolConnectionOf(event);
		if (connection && this.state) {
			this.state = {
				...this.state,
				toolConnections: {
					...this.state.toolConnections,
					[connection.turn]: connection.connected,
				},
			};
		}
		const where = this.place(key, event, ordinal, carrier);
		// A stream resends what it cannot know arrived: counted once.
		if (where === "after" && entry && !this.received.has(key)) this.newCount++;
		this.receive(key, event, ordinal);
		return where;
	}

	private receive(
		key: string,
		event: CanonicalEvent,
		ordinal: number | null,
	): void {
		const had = this.received.get(key);
		if (had) {
			had.dropped = false;
			this.stored(key, ordinal);
			return;
		}
		if (ordinal !== null && ordinal <= this.openedAt) return;
		this.received.set(key, { event, ordinal });
		this.receivedRead = null;
		if (this.received.size <= DELTA_MAX) return;
		// The oldest goes, but never an ask event: without them an answered ask would wait again.
		for (const [old, r] of this.received)
			if (!isAskEvent(r.event)) {
				this.received.delete(old);
				break;
			}
	}

	/** A received event's place in the record is known; one the last open covers is let go. */
	private stored(key: string, ordinal: number | null): void {
		const r = this.received.get(key);
		if (!r || ordinal === null) return;
		r.ordinal = ordinal;
		r.dropped = false;
		if (ordinal > this.openedAt) return;
		this.received.delete(key);
		this.receivedRead = null;
	}

	/** One copy per read, not per event: a live run upserts many times between renders (#1181). */
	private upsertEntry(entry: IndexEntry): void {
		if (!this.idx) return;
		if (this.idxShared) {
			this.idx = { ...this.idx, entries: [...this.idx.entries] };
			this.idxShared = false;
		}
		const index = this.idx;
		const entries = index.entries;
		// Halved, not walked: a reconnect replays rows from far back, and each step parses two keys.
		let i = 0;
		let end = entries.length;
		while (i < end) {
			const mid = (i + end) >> 1;
			if (compareKeys((entries[mid] as IndexEntry)[0], entry[0]) > 0) end = mid;
			else i = mid + 1;
		}
		if (i > 0 && (entries[i - 1] as IndexEntry)[0] === entry[0])
			entries[i - 1] = entry;
		else {
			entries.splice(i, 0, entry);
			index.total++;
		}
	}

	/** A provisional event sent live, before the record stored it. */
	applyLive(gen: number, event: CanonicalEvent): void {
		if (gen !== this.gen) return;
		this.take(event, null);
		this.trimHead();
		this.emit("append");
	}

	/**
	 * Drops what the last stream sent live and never committed. A new stream replays the live
	 * rows its process still holds; a crashed process held them only in memory (#1334 L3).
	 */
	dropLive(): void {
		for (const r of this.received.values())
			if (r.ordinal === null) r.dropped = true;
		let dropped = false;
		for (const [key, it] of this.items)
			if (it.ordinal === null) {
				this.items.delete(key);
				this.droppedLive.add(key);
				dropped = true;
			}
		if (!dropped) return;
		this.order = null;
		this.emit("replace");
	}

	/** Committed events and acks: the only thing that moves the cursor. */
	applyCommit(frame: CommitFrame): void {
		if (frame.gen !== this.gen) return;
		for (const { ordinal, event } of frame.events) this.take(event, ordinal);
		for (const [key, ordinal] of frame.acks) {
			this.droppedLive.delete(key);
			this.stored(key, ordinal);
			const it = this.items.get(key);
			if (it && it.ordinal === null) {
				this.order = null;
				this.items.set(key, { ...it, ordinal });
			}
		}
		this.through = Math.max(this.through, frame.through);
		this.trimHead();
		this.emit("append");
	}

	/**
	 * The reader left the live tail: the window stops growing there, new messages only count,
	 * and reaching the end pages the rest in (#1181), as a busy chat pauses on scroll-up.
	 */
	follow(on: boolean, live: boolean): void {
		this.following = on;
		if (on || !live || this.hasAfter || !this.hi) return;
		this.hasAfter = true;
		this.pausedAtEnd = true;
		this.emit("update");
	}

	/**
	 * Drops the oldest events past `LIVE_KEEP` while the reader follows the tail, with any event
	 * anchored to a dropped one, and moves their counts into the context the server would send.
	 */
	private trimHead(): void {
		if (!this.following || this.hasAfter) return;
		if (this.items.size <= LIVE_KEEP + LIVE_SLACK) return;
		const sorted = this.sorted();
		const { gone, context } = this.headCut(sorted, LIVE_KEEP);
		this.order = null;
		for (const key of Array.from(gone)) this.items.delete(key);
		for (const [id, key] of Array.from(this.openers))
			if (gone.has(key)) this.openers.delete(id);
		for (const k of Array.from(this.folded.keys()))
			if (gone.has(k)) this.folded.delete(k);
		this.context = context;
		this.lo = sorted.find((i) => !gone.has(i.key))?.key ?? this.lo;
		this.hasBefore = true;
		this.trimmed = true;
	}

	/**
	 * The oldest of `sorted` past the last `keep`, with any event anchored to one of them, and the
	 * context counts they carry, as the server's projection counts them (lightEntry).
	 */
	private headCut(
		sorted: readonly WindowItem[],
		keep: number,
	): { gone: Set<string>; context: PageContext } {
		const gone = new Set(
			sorted.slice(0, Math.max(0, sorted.length - keep)).map((i) => i.key),
		);
		for (const it of sorted) {
			const ref = anchorRefOf(it.event);
			const opener = ref && this.openers.get(`${ref.kind}#${ref.id}`);
			if (opener && gone.has(opener)) gone.add(it.key);
		}
		const context = { ...this.context };
		for (const it of sorted) {
			if (!gone.has(it.key)) continue;
			const e = it.event;
			context.stepsBefore += stepsOf(e);
			if (e.kind === "error") context.endsBefore++;
			if (e.kind === "operator_message") context.operatorsBefore++;
			if (e.kind === "agent_step" && !e.path.length && e.text.trim())
				context.agentBefore = true;
		}
		return { gone, context };
	}

	/** The stream ended: a provisional event never acked was not saved, and leaves (#1101 cat 12). */
	applyDone(frame: DoneFrame): void {
		if (frame.gen !== this.gen) return;
		this.through = Math.max(this.through, frame.through);
		this.lost = frame.lost;
		for (const r of this.received.values())
			if (r.ordinal === null) r.dropped = true;
		let dropped = 0;
		for (const [key, it] of Array.from(this.items))
			if (it.ordinal === null) {
				this.order = null;
				this.items.delete(key);
				dropped++;
			}
		this.unsaved += dropped + this.droppedLive.size;
		this.droppedLive.clear();
		this.tails.clear();
		this.emit("update");
	}

	clearNew(): void {
		if (this.newCount === 0) return;
		this.newCount = 0;
		this.emit("update");
	}

	/** Committed items only, the snapshot a later visit renders first. */
	snapshot(): WindowSnapshot | null {
		if (!this.index || !this.state || this.gen < 0) return null;
		const all = this.sorted().filter((i) => i.ordinal !== null);
		const { gone, context } = this.headCut(all, SNAPSHOT_ITEMS);
		const items = all.filter((i) => !gone.has(i.key));
		const first = items[0];
		const cutBefore = gone.size > 0;
		return {
			v: 1,
			gen: this.gen,
			through: this.through,
			index: this.index,
			items,
			lo: first?.key ?? this.lo,
			hi: this.hi,
			hasBefore: this.hasBefore || cutBefore,
			hasAfter: this.hasAfter,
			context,
			folded: Array.from(this.folded.values()).filter(
				(f) => !gone.has(f.turnKey),
			),
			state: this.state,
		};
	}

	/** Render a cached window first; `applyOpen` then replaces it with the server's. */
	hydrate(s: WindowSnapshot): void {
		if (this.source !== "none" || s.v !== 1) return;
		this.gen = s.gen;
		this.through = s.through;
		this.openedAt = s.through;
		this.index = s.index;
		this.state = s.state;
		this.clearWindow();
		for (const it of s.items) this.remember(it);
		this.lo = s.lo;
		this.hi = s.hi;
		this.hasBefore = s.hasBefore;
		this.hasAfter = s.hasAfter;
		this.context = s.context;
		for (const f of s.folded) this.folded.set(f.turnKey, f);
		this.source = "cached";
		this.emit("replace");
	}
}

/** Tool calls an event counts as, as the server's projection counts them (lightEntry). */
function stepsOf(e: CanonicalEvent): number {
	if (e.kind === "agent_step")
		return e.path.length === 0 ? e.toolCalls.length : 0;
	return e.kind === "harness_tool_call" ? 1 : 0;
}
