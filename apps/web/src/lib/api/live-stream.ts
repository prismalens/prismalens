// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	LiveBeat,
	LiveChange,
	LiveReset,
	ThreadActivity,
	ThreadFeed,
	ThreadWithRelations,
} from "@prismalens/wire";
import {
	type InfiniteData,
	partialMatchKey,
	type Query,
	type QueryClient,
} from "@tanstack/react-query";
import { HOME, hostOf, perHost } from "@/lib/host/session";
import { joinLiveChannel, type LiveChannel, type Relay } from "./live-channel";
import {
	ALL_TOPICS,
	invalidateTopics,
	markJoined,
	onRead,
	refresh,
	rereadInFlight,
	setConnected,
	setRetry,
	streamUp,
	trailingFor,
} from "./live-refresh";
import { orpc } from "./orpc-client";
import { onDeviceOffline, watchSilence } from "./stream-liveness";

const RETRY_MS = 3_000;
const place = perHost(() => ({
	/** Cuts this tab's wait before its next attempt short; set while it waits. */
	ownRetry: null as (() => void) | null,
	/** This page's place in the change stream: what a reconnect sends back as `after`. */
	lastCursor: undefined as string | undefined,
}));

const ACTIVITY_KEEP_MS = 60_000;
/** `textAt`: when `text` was said; a later activity without text never makes it newer. */
type Heard = ThreadActivity & { heard: number; textAt?: string };
/** The newest activity heard per thread, re-applied over any read that lands older. */
const activityMaps = new WeakMap<QueryClient, Map<string, Heard>>();
function activityOf(qc: QueryClient): Map<string, Heard> {
	let m = activityMaps.get(qc);
	if (!m) {
		m = new Map();
		activityMaps.set(qc, m);
	}
	return m;
}

/** Built once: an oRPC key goes through its proxy on every call. */
let keys: { feed: unknown[]; get: unknown[] } | null = null;
const patchKeys = () =>
	(keys ??= {
		feed: orpc.threads.feed.key(),
		get: orpc.threadRuns.get.key(),
	});

const newer = (a: string, b: string | null | undefined) =>
	!b || Date.parse(a) > Date.parse(b);

function patchFeed(feed: ThreadFeed, map: Map<string, Heard>): ThreadFeed {
	let changed = false;
	const units = feed.units.map((u) => {
		let hit = false;
		const threads = u.threads.map((t) => {
			const a = map.get(t.id);
			if (!a || !newer(a.at, t.lastActivityAt)) return t;
			hit = true;
			const said = a.text && a.textAt && newer(a.textAt, t.lastActivityAt);
			return {
				...t,
				lastActivityAt: a.at,
				...(said ? { latestText: a.text } : {}),
			};
		});
		if (!hit) return u;
		changed = true;
		return { ...u, threads };
	});
	return changed ? { ...feed, units } : feed;
}

/** Writes heard activity into one feed or thread query: newer only, never reordered, never fetched. */
function patch(qc: QueryClient, q: Query): void {
	const map = activityMaps.get(qc);
	if (!map?.size || q.state.isInvalidated || q.state.data === undefined) return;
	let next: unknown = q.state.data;
	const k = patchKeys();
	if (partialMatchKey(q.queryKey, k.feed)) {
		const data = q.state.data as InfiniteData<ThreadFeed>;
		const pages = data.pages.map((p) => patchFeed(p, map));
		if (pages.some((p, i) => p !== data.pages[i])) next = { ...data, pages };
	} else if (partialMatchKey(q.queryKey, k.get)) {
		const inv = q.state.data as ThreadWithRelations;
		const a = map.get(inv.id);
		if (a && inv.session && newer(a.at, inv.session.lastActivityAt))
			next = { ...inv, session: { ...inv.session, lastActivityAt: a.at } };
	}
	// Keeps the read's own time, so a patch never makes stale data look fresh (#1181).
	if (next !== q.state.data)
		qc.setQueryData(q.queryKey, next, { updatedAt: q.state.dataUpdatedAt });
}

/** Patches an agent's activity into the lists and its page in place. */
export function applyActivity(
	qc: QueryClient,
	activity: readonly ThreadActivity[],
): void {
	trailingFor(qc);
	const map = activityOf(qc);
	const now = Date.now();
	for (const [id, a] of Array.from(map))
		if (now - a.heard > ACTIVITY_KEEP_MS) map.delete(id);
	for (const a of activity) {
		const was = map.get(a.id);
		if (was && !newer(a.at, was.at)) continue;
		map.set(a.id, {
			...a,
			heard: now,
			...(a.text ? { textAt: a.at } : { text: was?.text, textAt: was?.textAt }),
		});
	}
	const k = patchKeys();
	for (const q of qc.getQueryCache().findAll({
		predicate: (q) =>
			partialMatchKey(q.queryKey, k.feed) || partialMatchKey(q.queryKey, k.get),
	}))
		patch(qc, q);
}

const parseCursor = (c: string) => {
	const [epoch, seq] = c.split(".");
	return { epoch, seq: Number(seq) };
};

/** Applies one message of the change stream, heard directly or relayed by the tab holding it. */
export function applyChange(
	qc: QueryClient,
	m: LiveChange | LiveReset | LiveBeat,
): void {
	const { reads } = hostOf(qc);
	const at = place(qc);
	if (!at.lastCursor) {
		markJoined(qc);
		reads.noteJoined(m.cursor, !("topics" in m), () => rereadInFlight(qc));
	}
	reads.noteApplied(m.cursor);
	if ("beat" in m) {
		at.lastCursor ??= m.cursor;
		return;
	}
	if ("reset" in m) {
		at.lastCursor = m.cursor;
		performance.mark("pl:live-reset");
		invalidateTopics(qc, ALL_TOPICS);
		return;
	}
	if (at.lastCursor) {
		const was = parseCursor(at.lastCursor);
		const now = parseCursor(m.cursor);
		if (was.epoch === now.epoch && now.seq <= was.seq) return;
	}
	at.lastCursor = m.cursor;
	if (m.topics.length) invalidateTopics(qc, m.topics, m.scope);
	if (m.detail?.length)
		refresh(qc, [
			...m.detail.map((id) => ({
				queryKey: orpc.threadRuns.get.key({ input: { id } }),
			})),
			{ queryKey: orpc.threadRuns.list.key() },
		]);
	if (m.activity?.length) applyActivity(qc, m.activity);
}

const relayOf = (m: LiveChange | LiveReset | LiveBeat): Relay =>
	"beat" in m
		? { kind: "beat", cursor: m.cursor }
		: "reset" in m
			? { kind: "reset", change: m }
			: { kind: "frame", change: m };

/** Holds the change stream open while `signal` lives, reconnecting from its cursor. */
async function holdStream(
	qc: QueryClient,
	signal: AbortSignal,
	relay: (m: Relay) => void,
): Promise<void> {
	const host = hostOf(qc);
	const at = place(qc);
	while (!signal.aborted) {
		// One attempt: a silent link, the device going offline or the page leaving ends it.
		const attempt = new AbortController();
		const end = () => attempt.abort();
		signal.addEventListener("abort", end, { once: true });
		const offOffline = onDeviceOffline(end);
		const watch = watchSilence(end);
		try {
			// A first connect replays from where this page's reads began, so nothing slips between.
			const stream = await host.client.live.changes(
				{ after: at.lastCursor ?? host.reads.readCursor() },
				{ signal: attempt.signal },
			);
			watch.open();
			setConnected(qc, true);
			relay({ kind: "status", connected: true });
			for await (const m of stream) {
				watch.beat();
				applyChange(qc, m);
				relay(relayOf(m));
			}
		} catch {
			// Dropped, silent or refused: poll until the next attempt connects.
		} finally {
			watch.stop();
			offOffline();
			signal.removeEventListener("abort", end);
		}
		if (signal.aborted) break;
		setConnected(qc, false);
		relay({ kind: "status", connected: false });
		await new Promise<void>((r) => {
			// Offline, the next try waits for the device to say it is back.
			const wait = navigator.onLine === false ? null : RETRY_MS;
			const t = wait === null ? undefined : setTimeout(done, wait);
			window.addEventListener("online", done);
			signal.addEventListener("abort", done);
			function done() {
				clearTimeout(t);
				window.removeEventListener("online", done);
				signal.removeEventListener("abort", done);
				at.ownRetry = null;
				r();
			}
			at.ownRetry = done;
		});
	}
}

/** Joins the browser's one change stream: this tab holds it, or hears it relayed. Returns the leave. */
export function startLiveStream(queryClient: QueryClient): () => void {
	const host = hostOf(queryClient);
	const at = place(queryClient);
	let channel: LiveChannel | undefined;
	channel = joinLiveChannel({
		scope: host.id === HOME ? "" : `:${host.id}:${host.epoch}`,
		lead: (signal) =>
			void holdStream(queryClient, signal, (m) => channel?.relay(m)),
		follow: (m) => {
			if (m.kind === "status") return setConnected(queryClient, m.connected);
			// A follower hears only what the leader relays after it joined; frames before that re-read once.
			const first = m.kind === "beat" ? m.cursor : m.change.cursor;
			if (!at.lastCursor && host.reads.missedSince(first, m.kind === "beat"))
				invalidateTopics(queryClient, ALL_TOPICS);
			applyChange(
				queryClient,
				m.kind === "beat" ? { beat: true, cursor: m.cursor } : m.change,
			);
		},
		retry: () => at.ownRetry?.(),
		connected: () => streamUp(queryClient),
		setConnected: (up) => setConnected(queryClient, up),
		cursor: () => at.lastCursor,
	});
	setRetry(queryClient, () => channel?.retry());
	const stop = () => {
		host.signal.removeEventListener("abort", stop);
		setRetry(queryClient, null);
		channel?.stop();
	};
	host.signal.addEventListener("abort", stop);
	return stop;
}

onRead(patch);
