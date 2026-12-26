// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AskAnswer,
	FollowUpKind,
	JobAttachment,
	JobMessageContext,
} from "@prismalens/contracts";
import type { AskResult, OutgoingMessage } from "@prismalens/engine";
import type { TurnTakes } from "../queue/run-queue.js";

/**
 * EventBus — the dispatch-layer fan-out seam that replaced Redis pub/sub.
 *
 * Like {@link ./job-store.js JobStore}, this sits OUTSIDE the engine and is not a port on
 * `conductRun`. It carries the two things Redis pub/sub used to carry besides the queue
 * itself:
 *
 *   1. the **run event relay** — canonical events on their way from a run to the SSE
 *      subscribers (`investigation:events:{id}`), and
 *   2. **cancel** — an out-of-band request that a live run stop
 *      (`investigation:cancel:{id}`).
 *
 * Both are delivered in-process by {@link InProcessEventBus}. A broker driver is an
 * optional cloud concern and is deliberately not built here.
 *
 * `subscriberCount` is load-bearing, not diagnostics: the cancel path needs to know
 * whether ANYONE received the request. Pub/sub has no retention, so zero receivers means
 * nobody will ever act on it and the caller must write the terminal state itself. The
 * in-process bus keeps that semantic identical to the Redis one it replaced.
 */

import type { CanonicalEvent } from "@prismalens/contracts";

export type EventBusHandler<T> = (message: T) => void;

/** Nest DI token for the process's EventBus. */
export const EVENT_BUS = Symbol("PRISMALENS_EVENT_BUS");

/**
 * What travels on a run's relay topic. `done` is the terminal sentinel that closes the
 * SSE stream — the in-process replacement for the `["__done__", {}]` message the Redis
 * relay used to carry.
 */
export type RelayMessage =
	{ kind: "event"; event: CanonicalEvent } | { kind: "done" };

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

/** The relay topic for one investigation's canonical event stream. */
export function runEventsTopic(investigationId: string): string {
	return `investigation:events:${investigationId}`;
}

/** The out-of-band cancel topic for one investigation. */
export function runCancelTopic(investigationId: string): string {
	return `investigation:cancel:${investigationId}`;
}

/** The agent a run resolved at start; the dispatcher counts the run against it (#1334 L10). */
export function runAgentTopic(investigationId: string): string {
	return `investigation:agent:${investigationId}`;
}

export function runMessageTopic(investigationId: string): string {
	return `investigation:message:${investigationId}`;
}

/** An operator message for a live run; the holder answers through `reply`. */
export interface RunMessageRequest {
	said: OutgoingMessage;
	mode: "queue" | "now";
	/** Files that go with it, as the job reads them (R4.3). */
	attachments?: JobAttachment[];
	/** What the message asks for; the turn that receives it checks it (#804 OBJ-032). */
	kind?: FollowUpKind;
	/** A queued message's id, which its events carry (#820). */
	id?: string;
	/** Its quotes and references, and the text they add for the agent (#1024). */
	context?: JobMessageContext;
	reply(state: MessageState): void;
}

export function runAskTopic(investigationId: string): string {
	return `investigation:ask:${investigationId}`;
}

/** The operator's answer to one of the run's asks (#673 w21, #1024). */
export interface RunAskRequest {
	askId: string;
	answer: AskAnswer;
	/** null: no ask by that id waits, or the answer does not fit it. */
	reply(result: AskResult | "invalid" | null): void;
}

export function runSubagentTopic(investigationId: string): string {
	return `investigation:subagent:${investigationId}`;
}

/** Stop one sub-agent of the run (#1025): `false` when the agent did not grant its cancel. */
export interface RunSubagentRequest {
	sessionId: string;
	reply(result: boolean | null): void;
}

export function runInterruptTopic(investigationId: string): string {
	return `investigation:interrupt:${investigationId}`;
}

/** A Send now ends the turn that runs (#1334). */
export interface RunInterruptRequest {
	/** The turn it was asked for; absent, it only asks which turn runs. */
	turnId?: number;
	reply(state: {
		turnId: number | null;
		stopped: boolean;
		asking: boolean;
		/** What the turn takes from a message while it works. */
		takes: TurnTakes;
	}): void;
}

/** The thread's line changed: a run that works on it may take something from it. */
export function threadLineTopic(investigationId: string): string {
	return `investigation:line:${investigationId}`;
}

export function runQueueTopic(investigationId: string): string {
	return `investigation:queue:${investigationId}`;
}

/** Edit (`text`) or withdraw (`null`) a queued message before the run claims it (#1024). */
export interface RunQueueRequest {
	messageId: string;
	text: string | null;
	/** null: it was claimed, or never queued on this run. */
	reply(state: "edited" | "withdrawn" | null): void;
}

/** `conflict`: the receiving turn owes something else than the message asks for. */
export type MessageState = "queued" | "sent" | "conflict" | null;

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
