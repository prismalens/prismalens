// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { imeKey } from "@/lib/takes-keys";

export { GO_SHORTCUTS } from "@/lib/places";

type KeyHandler = (e: KeyboardEvent) => void;
const lists = new WeakMap<EventTarget, Map<string, Set<KeyHandler>>>();

/**
 * The one place keys are listened for (L6): a handler joins its target's list for
 * its event and phase, and one real listener for each calls the list in order.
 * Returns the unsubscribe, so an effect can `return listenKeys(onKey)`.
 */
export function listenKeys(
	handler: KeyHandler,
	opts: {
		target?: EventTarget;
		capture?: boolean;
		type?: "keydown" | "keyup";
	} = {},
): () => void {
	const target = opts.target ?? window;
	const capture = !!opts.capture;
	const type = opts.type ?? "keydown";
	const phase = `${type}:${capture}`;
	const phases = lists.get(target) ?? new Map<string, Set<KeyHandler>>();
	lists.set(target, phases);
	let set = phases.get(phase);
	if (!set) {
		const handlers = new Set<KeyHandler>();
		const fire = (e: Event) => {
			if (type === "keydown" && imeKey(e as KeyboardEvent)) return;
			for (const h of Array.from(handlers)) h(e as KeyboardEvent);
		};
		(handlers as Set<KeyHandler> & { fire?: (e: Event) => void }).fire = fire;
		set = handlers;
		phases.set(phase, set);
		target.addEventListener(type, fire, capture);
	}
	const own = set;
	own.add(handler);
	return () => {
		own.delete(handler);
		if (own.size) return;
		const fire = (own as Set<KeyHandler> & { fire?: (e: Event) => void }).fire;
		if (fire) target.removeEventListener(type, fire, capture);
		phases.delete(phase);
	};
}
