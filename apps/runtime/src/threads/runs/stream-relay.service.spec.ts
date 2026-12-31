// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * StreamRelayService tests.
 *
 * The property that carries the most weight here is that ONE thread id can be
 * relayed MORE THAN ONCE. `attach` is called when a job is enqueued and again when it is
 * claimed, so a retried run re-attaches an id whose previous attempt already completed.
 * Everything the relay exposes — `isActive`, replay, the `done` sentinel, the TTL
 * cleanup timer — is keyed on a per-id buffer, so an attempt that inherits its
 * predecessor's buffer is wrong in every one of those directions at once.
 *
 * The bus is the real {@link InProcessEventBus}: the relay's whole job is what it does
 * with what arrives on that topic, and a hand-rolled double would only re-describe it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalEvent, LiveText } from "@prismalens/wire";
import {
	InProcessEventBus,
	type RelayMessage,
	runEventsTopic,
} from "../dispatch/event-bus.js";
import { StreamRelayService } from "./stream-relay.service.js";
import { startService, stopService } from "../../../test/support/running.js";

const ID = "inv-1";
const RUN_ID = "11111111-1111-4111-8111-111111111111";

/** Buffer size the relay bounds replay at. Mirrors BUFFER_SIZE. */
const BUFFER_SIZE = 50;
/** Buffer TTL after a stream completes. Mirrors BUFFER_TTL_MS. */
const BUFFER_TTL_MS = 60_000;
/** Age at which an unfinished buffer is swept. Mirrors MAX_IDLE_BUFFER_MS. */
const MAX_ACTIVE_BUFFER_AGE_MS = 600_000;
/** Deferral on a terminal outcome with no live stream behind it. Mirrors TERMINAL_DELAY_MS. */
const TERMINAL_DELAY_MS = 50;
/** Sweep tick. Mirrors SWEEP_INTERVAL_MS. */
const SWEEP_INTERVAL_MS = 60_000;

/**
 * An `error` event — the narrowest shape in the canonical union, so `text` carries the
 * marker identifying which attempt produced it without any other field getting in the way.
 */
function event(text: string, seq = 0): CanonicalEvent {
	return {
		kind: "error",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		ts: new Date(0).toISOString(),
		message: text,
	};
}

/** The marker back out, without casting. */
function marker(e: CanonicalEvent): string {
	return e.kind === "error" ? e.message : e.kind;
}

describe("StreamRelayService", () => {
	let bus: InProcessEventBus;
	let relay: StreamRelayService;

	/** Push an event onto the run's relay topic, the way a live run does. */
	function publish(text: string, seq = 0, id = ID): void {
		bus.publish<RelayMessage>(runEventsTopic(id), {
			kind: "event",
			event: event(text, seq),
		});
	}

	/** Push the terminal sentinel that closes the stream. */
	function publishDone(id = ID): void {
		bus.publish<RelayMessage>(runEventsTopic(id), { kind: "done" });
	}

	/**
	 * Subscribe and collect what the subscriber actually receives.
	 *
	 * `onDone` and `onUnknown` are separate spies on purpose: they are the relay's two
	 * terminal outcomes, and a test that only ever asserts "something terminal happened"
	 * cannot see the defect where UNKNOWN is served the clean `done` of FINISHED (#388).
	 */
	function collect(id = ID) {
		const events: string[] = [];
		const onDone = vi.fn();
		const onUnknown = vi.fn();
		const subscription = relay.subscribe(
			id,
			(e) => events.push(marker(e)),
			onDone,
			onUnknown,
		);
		return { events, onDone, onUnknown, ...subscription };
	}

	beforeEach(() => {
		// Fake timers first: the relay sweeps on an interval, and the TTL cleanup asserted on is minutes out.
		vi.useFakeTimers();
		bus = new InProcessEventBus();
		relay = new StreamRelayService(bus);
		void startService(relay);
	});

	afterEach(async () => {
		await stopService(relay);
		vi.useRealTimers();
	});

	describe("a single run", () => {
		it("delivers live events to a subscriber that joined before the first event", () => {
			relay.attach(ID);
			const sub = collect();

			publish("a1", 0);
			publish("a2", 1);

			expect(sub.events).toEqual(["a1", "a2"]);
			expect(sub.onDone).not.toHaveBeenCalled();
		});

		it("replays the buffer to a late joiner, then closes the stream with done", () => {
			relay.attach(ID);
			publish("a1", 0);
			publish("a2", 1);

			const sub = collect();

			expect(sub.events).toEqual(["a1", "a2"]);
			expect(sub.onDone).not.toHaveBeenCalled();
			expect(relay.isActive(ID)).toBe(true);

			publishDone();

			expect(sub.onDone).toHaveBeenCalledOnce();
			expect(relay.isActive(ID)).toBe(false);
		});

		it("replays to a subscriber that arrives after completion, then signals done", () => {
			relay.attach(ID);
			publish("a1", 0);
			publishDone();

			const sub = collect();

			expect(sub.events).toEqual(["a1"]);
			// The done for an already-finished stream is deferred a tick so the caller
			// can wire up its writer before the stream closes under it.
			expect(sub.onDone).not.toHaveBeenCalled();
			vi.advanceTimersByTime(50);
			expect(sub.onDone).toHaveBeenCalledOnce();
		});

		it("stops delivering once the subscriber unsubscribes", () => {
			relay.attach(ID);
			const sub = collect();

			publish("a1", 0);
			sub.unsubscribe();
			publish("a2", 1);
			publishDone();

			expect(sub.events).toEqual(["a1"]);
			expect(sub.onDone).not.toHaveBeenCalled();
		});

		it(`bounds replay at the last ${BUFFER_SIZE} events`, () => {
			relay.attach(ID);
			for (let i = 0; i < BUFFER_SIZE + 10; i++) publish(`e${i}`, i);

			const sub = collect();

			expect(sub.events).toHaveLength(BUFFER_SIZE);
			expect(sub.events[0]).toBe("e10");
			expect(sub.events.at(-1)).toBe(`e${BUFFER_SIZE + 9}`);
		});

		it("opens a buffer for an event that arrives with no attach behind it", () => {
			relay.emit(ID, event("orphan"));

			expect(relay.isActive(ID)).toBe(true);
			expect(collect().events).toEqual(["orphan"]);
		});

		it("delivers EVERY live event to a late joiner, not just the ones past the replay count", () => {
			relay.attach(ID);
			publish("a1", 0);
			publish("a2", 1);

			// Joins with two events already buffered, so replayCount was 2.
			const sub = collect();
			publish("a3", 2);
			publish("a4", 3);

			// The old positional guard suppressed exactly as many live events as it had
			// replayed, on the theory that an event could arrive DURING the replay. It
			// cannot: the replay loop is synchronous. So it never dropped a duplicate,
			// it dropped a3 and a4 — the first genuinely new events this client saw.
			expect(sub.events).toEqual(["a1", "a2", "a3", "a4"]);
			expect(sub.onDone).not.toHaveBeenCalled();
		});
	});

	/**
	 * UNKNOWN and FINISHED must not be the same thing to a client.
	 *
	 * `done` asserts "this topic ended and you saw all of it". FINISHED can assert that;
	 * UNKNOWN cannot, because an absent buffer is equally what a still-running run looks
	 * like from a process that restarted or has not reclaimed the job yet. When the state
	 * model first landed it routed both through the same `done`, and the sole client had
	 * no way to tell them apart: a mid-restart subscriber marked a live thread
	 * completed and never reconnected (#388, on top of #369/#370/#371).
	 */
	describe("a topic with no live stream behind it", () => {
		it("ends an id the relay has never heard of WITHOUT a clean done", () => {
			const sub = collect("never-relayed");

			expect(sub.events).toEqual([]);
			vi.advanceTimersByTime(TERMINAL_DELAY_MS);
			expect(sub.onUnknown).toHaveBeenCalledOnce();
			// The falsifier. Routing UNKNOWN through `onDone` is the #388 defect: on the
			// wire that is byte-identical to a genuinely finished run.
			expect(sub.onDone).not.toHaveBeenCalled();
		});

		it("ends a subscriber that arrives after the finished buffer was TTL-swept WITHOUT a clean done", () => {
			relay.attach(ID);
			publish("a1", 0);
			publishDone();

			// Past the TTL: the buffer is gone, and buffer-absent used to be read as
			// "assume live" — a 200 SSE stream with no frames and no done, forever.
			vi.advanceTimersByTime(BUFFER_TTL_MS);

			const sub = collect();

			expect(sub.events).toEqual([]);
			vi.advanceTimersByTime(TERMINAL_DELAY_MS);
			// The run really did finish, but this process can no longer prove it, and a
			// TTL sweep is indistinguishable from a restart. It gets the UNKNOWN answer.
			expect(sub.onUnknown).toHaveBeenCalledOnce();
			expect(sub.onDone).not.toHaveBeenCalled();
		});

		it("still serves a clean done from the retained buffer BEFORE the TTL sweeps it", () => {
			relay.attach(ID);
			publish("a1", 0);
			publishDone();

			// FINISHED, not UNKNOWN — the buffer is the evidence, and the contrast with
			// the test above is the entire distinction the two outcomes encode.
			const sub = collect();

			expect(sub.events).toEqual(["a1"]);
			vi.advanceTimersByTime(TERMINAL_DELAY_MS);
			expect(sub.onDone).toHaveBeenCalledOnce();
			expect(sub.onUnknown).not.toHaveBeenCalled();
		});

		it("cancels the deferred outcome when the client disconnects first", () => {
			const sub = collect("never-relayed");

			sub.unsubscribe();
			vi.advanceTimersByTime(TERMINAL_DELAY_MS * 10);

			expect(sub.onDone).not.toHaveBeenCalled();
			expect(sub.onUnknown).not.toHaveBeenCalled();
		});
	});

	describe("re-attach — a second run attempt on the same thread id", () => {
		/** Run attempt 1 to completion, leaving its buffer and TTL timer behind. */
		function runAttemptOne(): void {
			relay.attach(ID);
			publish("attempt1", 0);
			publishDone();
		}

		it("is a no-op while the run is still relaying, so a duplicate attach keeps the buffer", () => {
			relay.attach(ID);
			publish("a1", 0);

			relay.attach(ID);

			// The enqueue/claim pair must not cost the run its buffered events, nor
			// leave two subscriptions racing the same topic.
			expect(collect().events).toEqual(["a1"]);
			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(1);
		});

		it("resets the buffer, so attempt 2 subscribers see neither attempt 1's events nor an immediate done", () => {
			runAttemptOne();

			relay.attach(ID);
			publish("attempt2", 0);

			const sub = collect();

			expect(sub.events).toEqual(["attempt2"]);
			// Nothing deferred is waiting to close this subscriber either — the 50ms
			// already-completed path must not have been taken.
			vi.advanceTimersByTime(1_000);
			expect(sub.onDone).not.toHaveBeenCalled();
		});

		it("reports isActive() true for the live second attempt", () => {
			runAttemptOne();
			expect(relay.isActive(ID)).toBe(false);

			relay.attach(ID);

			expect(relay.isActive(ID)).toBe(true);
		});

		it("cancels attempt 1's cleanup timer, so it cannot wipe attempt 2's buffer", () => {
			runAttemptOne();

			// Retry lands partway through attempt 1's TTL window.
			vi.advanceTimersByTime(BUFFER_TTL_MS / 2);
			relay.attach(ID);
			publish("attempt2", 0);

			// Push past the moment attempt 1's cleanup was scheduled for.
			vi.advanceTimersByTime(BUFFER_TTL_MS);

			expect(relay.isActive(ID)).toBe(true);
			expect(collect().events).toEqual(["attempt2"]);
		});

		it("ages the stale sweep from attempt 2's start, not attempt 1's", async () => {
			relay.attach(ID);
			// Attempt 1 hangs and is swept, which completes it and schedules its TTL.
			await vi.advanceTimersByTimeAsync(MAX_ACTIVE_BUFFER_AGE_MS + SWEEP_INTERVAL_MS);
			expect(relay.isActive(ID)).toBe(false);

			relay.attach(ID);
			publish("attempt2", 0);

			// A sweep tick that would have condemned attempt 1's createdAt must leave
			// this attempt alone.
			await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS * 2);

			expect(relay.isActive(ID)).toBe(true);
			expect(collect().events).toEqual(["attempt2"]);
		});
	});

	describe("cleanup timers", () => {
		it("does not leak a timer when complete() runs twice for one thread", () => {
			relay.attach(ID);

			relay.complete(ID);
			const pendingAfterFirst = vi.getTimerCount();

			relay.complete(ID);

			// A second complete replaces the pending cleanup rather than orphaning it.
			// Without the clear, the first handle is unreachable and still armed.
			expect(vi.getTimerCount()).toBe(pendingAfterFirst);
		});

		it("drops the buffer once the TTL expires after completion", () => {
			relay.attach(ID);
			publish("a1", 0);
			publishDone();
			expect(collect().events).toEqual(["a1"]);

			vi.advanceTimersByTime(BUFFER_TTL_MS);

			expect(relay.isActive(ID)).toBe(false);
			expect(collect().events).toEqual([]);
		});
	});

	describe("stale sweep", () => {
		it("force-completes a run that never sent done", async () => {
			relay.attach(ID);
			publish("a1", 0);
			const sub = collect();

			await vi.advanceTimersByTimeAsync(MAX_ACTIVE_BUFFER_AGE_MS + SWEEP_INTERVAL_MS);

			expect(sub.onDone).toHaveBeenCalledOnce();
			expect(relay.isActive(ID)).toBe(false);
			// The sweep also drops the relay subscription, so a late event from the
			// hung run cannot resurrect the buffer.
			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(0);
		});

		it("leaves a young unfinished run alone", async () => {
			relay.attach(ID);
			publish("a1", 0);

			await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS * 2);

			expect(relay.isActive(ID)).toBe(true);
		});

		it("never truncates a run that keeps emitting past the idle threshold", async () => {
			relay.attach(ID);
			const sub = collect();

			// Twenty minutes of steady output — double the threshold. The sweep used to
			// key on the buffer's total AGE, so it completed and detached this run at
			// minute ten while the child was still working, and nothing re-attaches.
			const ticks = (MAX_ACTIVE_BUFFER_AGE_MS / SWEEP_INTERVAL_MS) * 2;
			for (let i = 0; i < ticks; i++) {
				await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS);
				publish(`e${i}`, i);
			}

			expect(sub.events).toHaveLength(ticks);
			expect(sub.onDone).not.toHaveBeenCalled();
			expect(relay.isActive(ID)).toBe(true);
			// Still relaying, so the run's remaining events still have a subscriber.
			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(1);
		});

		it("sweeps a run that has gone silent for longer than the idle threshold", async () => {
			relay.attach(ID);
			publish("a1", 0);
			const sub = collect();

			// Emits for a while, then wedges.
			await vi.advanceTimersByTimeAsync(MAX_ACTIVE_BUFFER_AGE_MS / 2);
			publish("a2", 1);
			await vi.advanceTimersByTimeAsync(MAX_ACTIVE_BUFFER_AGE_MS + SWEEP_INTERVAL_MS);

			expect(sub.onDone).toHaveBeenCalledOnce();
			expect(relay.isActive(ID)).toBe(false);
			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(0);
		});
	});

	describe("teardown", () => {
		it("a stop drops subscriptions, buffers and every pending timer", async () => {
			relay.attach(ID);
			publish("a1", 0);
			relay.complete(ID);
			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(1);

			await stopService(relay);

			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(0);
			expect(relay.isActive(ID)).toBe(false);
			expect(vi.getTimerCount()).toBe(0);
		});

		it("a run admitted after the relay stopped opens no buffer and no subscription", async () => {
			await stopService(relay);

			relay.attach(ID);
			const sub = collect();
			vi.runOnlyPendingTimers();

			// A finished buffer would end this subscriber with `onDone`.
			expect(sub.onUnknown).toHaveBeenCalledOnce();
			expect(sub.onDone).not.toHaveBeenCalled();
			expect(bus.subscriberCount(runEventsTopic(ID))).toBe(0);
		});
	});
	describe("a lane's text so far", () => {
		const frame = (lane: "text" | "thought", text: string): LiveText => ({
			lane,
			text,
			seq: 4,
			ts: new Date(0).toISOString(),
		});
		const publishText = (lane: "text" | "thought", text: string): void => {
			bus.publish<RelayMessage>(runEventsTopic(ID), {
				kind: "text",
				text: frame(lane, text),
			});
		};
		/** Events and texts in the order one subscriber got them. */
		function follow() {
			const got: string[] = [];
			const sub = relay.subscribe(
				ID,
				(e) => got.push(`event:${marker(e)}`),
				() => got.push("done"),
				() => got.push("unknown"),
				(t) => got.push(`${t.lane}:${t.text}`),
			);
			return { got, ...sub };
		}

		it("reaches a live subscriber, every frame of it, in order with the events", () => {
			relay.attach(ID);
			const { got } = follow();
			publishText("text", "One.");
			publishText("text", "One. Two.");
			publish("step", 1);
			expect(got).toEqual(["text:One.", "text:One. Two.", "event:step"]);
		});

		it("gives a late joiner only each lane's latest, after the buffered events", () => {
			relay.attach(ID);
			publish("first", 1);
			publishText("thought", "Hm");
			publishText("text", "One.");
			publishText("text", "One. Two.");
			const { got } = follow();
			expect(got).toEqual(["event:first", "thought:Hm", "text:One. Two."]);
		});

		it("stays out of the event ring: a full ring of events still replays whole beside it", () => {
			relay.attach(ID);
			for (let i = 0; i < BUFFER_SIZE; i++) publish(`e${i}`, i);
			for (let i = 0; i < BUFFER_SIZE; i++) publishText("text", `t${i}`);
			const { got } = follow();
			expect(got).toHaveLength(BUFFER_SIZE + 1);
			expect(got[0]).toBe("event:e0");
			expect(got.at(-1)).toBe(`text:t${BUFFER_SIZE - 1}`);
		});

		it("lets a lane's text go when an empty one says its event took it", () => {
			relay.attach(ID);
			publishText("text", "One.");
			publishText("thought", "Hm");
			publishText("text", "");
			publish("the step", 1);
			const { got } = follow();
			expect(got).toEqual(["event:the step", "thought:Hm"]);
		});

		it("is gone once the run is done: a late joiner replays the events and the end only", () => {
			relay.attach(ID);
			publish("the step", 1);
			publishText("text", "Left over");
			publishDone();
			const { got } = follow();
			vi.advanceTimersByTime(TERMINAL_DELAY_MS);
			expect(got).toEqual(["event:the step", "done"]);
		});

		it("is dropped for a thread nothing is relaying", () => {
			relay.text(ID, frame("text", "No one listens"));
			expect(relay.isActive(ID)).toBe(false);
			const { got } = follow();
			vi.advanceTimersByTime(TERMINAL_DELAY_MS);
			expect(got).toEqual(["unknown"]);
		});
	});
});
