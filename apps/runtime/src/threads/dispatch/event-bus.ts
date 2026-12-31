// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, LiveText } from "@prismalens/wire";

/**
 * Carries each run's canonical events to whoever follows the thread. A run is told or asked
 * something directly, through {@link ./dispatcher.js Dispatcher.run}.
 */

export type EventBusHandler<T> = (message: T) => void;

/**
 * What travels on a run's relay topic. `done` is the terminal sentinel that closes the
 * SSE stream — the in-process replacement for the `["__done__", {}]` message the Redis
 * relay used to carry.
 */
export type RelayMessage =
	| { kind: "event"; event: CanonicalEvent }
	/** A lane's text so far, for whoever watches now; no record holds it. */
	| { kind: "text"; text: LiveText }
	| { kind: "done" };

export interface EventBus {
	publish<T>(
		topic: string,
		message: T,
		onError?: (error: unknown) => void,
	): number;
	subscribe<T>(
		topic: string,
		handler: EventBusHandler<T>,
	): { unsubscribe: () => void };
	subscriberCount(topic: string): number;
}

/** The relay topic for one thread's canonical event stream. */
export function runEventsTopic(threadId: string): string {
	return `thread:events:${threadId}`;
}

/** `conflict`: the receiving turn owes something else than the message asks for. */
export type MessageState = "queued" | "sent" | null;

/**
 * In-process EventBus over plain Sets of handlers.
 *
 * Deliberately NOT Node's EventEmitter: `setMaxListeners(0)` warnings aside, we need an
 * exact subscriber count per topic and empty topics pruned, and a Map of Sets gives both
 * without fighting the emitter's semantics.
 */
export class InProcessEventBus implements EventBus {
	private readonly topics = new Map<string, Set<EventBusHandler<never>>>();

	publish<T>(
		topic: string,
		message: T,
		onError?: (error: unknown) => void,
	): number {
		const handlers = this.topics.get(topic);
		if (!handlers || handlers.size === 0) return 0;
		// Snapshot: a handler may unsubscribe itself while we are delivering.
		let delivered = 0;
		for (const handler of [...handlers]) {
			// Each subscriber gets its own error boundary. One throwing SSE writer must
			// not stop delivery to the others, and must never propagate into the
			// publisher — a run emitting an event, or a controller requesting a cancel,
			// is not the right place to surface a subscriber's bug.
			try {
				(handler as EventBusHandler<T>)(message);
			} catch (error) {
				onError?.(error);
			}
			// Counted per ATTEMPTED delivery, including a thrower: the cancel path's
			// contract is "did anyone receive this", and a subscriber that received the
			// message and then threw did receive it.
			delivered++;
		}
		return delivered;
	}

	subscribe<T>(
		topic: string,
		handler: EventBusHandler<T>,
	): { unsubscribe: () => void } {
		let handlers = this.topics.get(topic);
		if (!handlers) {
			handlers = new Set();
			this.topics.set(topic, handlers);
		}
		handlers.add(handler as EventBusHandler<never>);
		return {
			unsubscribe: () => {
				const set = this.topics.get(topic);
				if (!set) return;
				set.delete(handler as EventBusHandler<never>);
				if (set.size === 0) this.topics.delete(topic);
			},
		};
	}

	subscriberCount(topic: string): number {
		return this.topics.get(topic)?.size ?? 0;
	}

	/** Drop every subscription. Shutdown only. */
	clear(): void {
		this.topics.clear();
	}
}
