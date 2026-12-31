// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AsyncLocalStorage } from "node:async_hooks";
import type { LiveText, LiveTextLane } from "@prismalens/wire/schemas";
import * as clock from "../clock.js";
import { LIVE_TEXT_GAP_MS, paceLiveText } from "./live-text-pacing.js";
import { scrubSoFar } from "./redact.js";

/** A lane's text no event carries yet, as the adapter holds it; "" once an event took it. */
export interface HeldText {
	lane: LiveTextLane;
	text: string;
	/** The seq the event that takes this text is expected to get. */
	seq: number;
	/** The values the adapter scrubs from what the agent writes. */
	secrets: readonly string[];
}
export type HeldTextPort = (held: HeldText) => void;
/** Where a lane's text so far goes to be shown; nothing behind it stores a frame. */
export type LiveTextSink = (text: LiveText) => void;

// The run loop hands neither the adapter nor the conductor a port for text, so both
// read theirs from the async context their caller ran them in.
const held = new AsyncLocalStorage<HeldTextPort | undefined>();
const sink = new AsyncLocalStorage<LiveTextSink>();

export const heldTextPort = (): HeldTextPort | undefined => held.getStore();
/** Runs `fn` with `port` as its adapters' port; undefined gives them none, whatever the caller had. */
export const withHeldText = <T>(
	port: HeldTextPort | undefined,
	fn: () => T,
): T => held.run(port, fn);
export const liveTextSink = (): LiveTextSink | undefined => sink.getStore();
export const withLiveText = <T>(to: LiveTextSink, fn: () => T): T =>
	sink.run(to, fn);

interface LaneState {
	text: string;
	seq: number;
	secrets: readonly string[];
	sent: number;
	/** What the last frame showed; an unchanged text sends no frame. */
	shown: string;
	lastSentAt: number | null;
	lastChunkAt: number;
	lookedAt: number;
	timer?: ReturnType<typeof clock.setTimeout>;
	wakeAt?: number;
}

/**
 * Turns the adapter's held text into paced frames: each carries the lane's whole text up to
 * the last block boundary, scrubbed, and an empty one says the lane's event took it.
 */
export class LiveTextPacer {
	private readonly lanes = new Map<LiveTextLane, LaneState>();

	constructor(
		private readonly out: LiveTextSink,
		private readonly secrets: readonly string[],
		private readonly now: () => number = Date.now,
	) {}

	take(h: HeldText): void {
		if (!h.text) {
			this.clear(h.lane);
			return;
		}
		const at = this.now();
		const s = this.lanes.get(h.lane) ?? {
			text: "",
			seq: h.seq,
			secrets: h.secrets,
			sent: 0,
			shown: "",
			lastSentAt: null,
			lastChunkAt: at,
			lookedAt: Number.NEGATIVE_INFINITY,
		};
		this.lanes.set(h.lane, s);
		s.text = h.text;
		s.seq = h.seq;
		s.secrets = h.secrets;
		s.lastChunkAt = at;
		// One look per gap: a look reads the whole text, and chunks come many times a second.
		if (at - s.lookedAt >= LIVE_TEXT_GAP_MS) this.look(h.lane, s);
		else this.wake(h.lane, s, s.lookedAt + LIVE_TEXT_GAP_MS);
	}

	/** Stops every timer; no frame follows. */
	stop(): void {
		for (const s of this.lanes.values()) clock.clearTimeout(s.timer);
		this.lanes.clear();
	}

	private clear(lane: LiveTextLane): void {
		const s = this.lanes.get(lane);
		if (!s) return;
		clock.clearTimeout(s.timer);
		this.lanes.delete(lane);
		if (s.shown) this.send(lane, "", s.seq);
	}

	private send(lane: LiveTextLane, text: string, seq: number): void {
		this.out({ lane, text, seq, ts: new Date(this.now()).toISOString() });
	}

	private look(lane: LiveTextLane, s: LaneState): void {
		clock.clearTimeout(s.timer);
		s.timer = undefined;
		s.wakeAt = undefined;
		const at = this.now();
		s.lookedAt = at;
		const { release, wakeAt } = paceLiveText(s, at);
		if (release !== null) {
			s.sent = release;
			s.lastSentAt = at;
			const shown = scrubSoFar(s.text.slice(0, release), [
				...s.secrets,
				...this.secrets,
			]);
			if (shown && shown !== s.shown) {
				s.shown = shown;
				this.send(lane, shown, s.seq);
			}
		}
		if (wakeAt !== null) this.wake(lane, s, wakeAt);
	}

	private wake(lane: LiveTextLane, s: LaneState, when: number): void {
		if (s.timer !== undefined && (s.wakeAt ?? 0) <= when) return;
		clock.clearTimeout(s.timer);
		s.wakeAt = when;
		s.timer = clock.setTimeout(
			() => {
				s.timer = undefined;
				if (this.lanes.get(lane) === s) this.look(lane, s);
			},
			Math.max(1, when - this.now()),
		);
		s.timer.unref?.();
	}
}
