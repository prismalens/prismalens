// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Admission and completion for every action run (#1335, KIT1-1): one key is an action id
 * plus its target, so a button, a menu row, a shortcut, the palette and a form submit on
 * the same object admit one write, and every control bound to that key shows it pending.
 */

import type { QueryKey } from "@tanstack/react-query";

export type Concurrency = "single" | "latest" | "every";

/** What one admitted run may call to keep a step's result across a failed attempt. */
export interface RunIo {
	/** Runs `fn` once per attempt: a step that completed returns its kept value on a retry. */
	step: <T>(id: string, fn: () => Promise<T> | T) => Promise<T>;
}

/** What a run settled as; `superseded` is a `latest` activation a newer one replaced. */
export type Outcome =
	| { status: "done"; value: unknown }
	| { status: "failed"; error: unknown }
	| { status: "superseded" };

interface Attempt {
	readonly id: number;
	readonly kept: Map<string, unknown>;
}

interface Slot {
	inFlight: Promise<Outcome> | null;
	queued: {
		run: (io: RunIo) => unknown;
		resolve: (o: Outcome) => void;
	} | null;
}

const slots = new Map<string, Slot>();
const attempts = new Map<string, Attempt>();
/** How many `every` runs are in flight per key: none queue, but each shows the key pending. */
const running = new Map<string, number>();
const listeners = new Set<() => void>();
let nextAttempt = 1;
let version = 0;

const tell = () => {
	version++;
	for (const l of listeners) l();
};

export function subscribeAdmission(l: () => void): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}

/** Changes whenever any key's pending state does: a `useSyncExternalStore` snapshot. */
export const admissionVersion = () => version;

/** True while a run for this key is in flight or queued. */
export function isPending(key: string): boolean {
	const s = slots.get(key);
	return !!(s?.inFlight || s?.queued || running.get(key));
}

/** The attempt a failed run left behind for this key, if any: its id and the steps it kept. */
export function attemptOf(
	key: string,
): { id: number; steps: string[] } | undefined {
	const a = attempts.get(key);
	return a && { id: a.id, steps: [...a.kept.keys()] };
}

/** The value an unfinished attempt kept for one step, so a form can show what a retry resumes. */
export function keptStep(key: string, stepId: string): unknown {
	return attempts.get(key)?.kept.get(stepId);
}

function ioFor(key: string, checkpoints: boolean): RunIo {
	if (!checkpoints) return { step: async (_id, fn) => fn() };
	let a = attempts.get(key);
	if (!a) {
		a = { id: nextAttempt++, kept: new Map() };
		attempts.set(key, a);
	}
	const attempt = a;
	return {
		step: async <T>(id: string, fn: () => Promise<T> | T): Promise<T> => {
			if (attempt.kept.has(id)) return attempt.kept.get(id) as T;
			const v = await fn();
			attempt.kept.set(id, v);
			return v;
		},
	};
}

async function settle(
	key: string,
	run: (io: RunIo) => unknown,
	checkpoints: boolean,
): Promise<Outcome> {
	try {
		const value = await run(ioFor(key, checkpoints));
		// Success ends the attempt: a later activation starts fresh and never resumes it.
		attempts.delete(key);
		return { status: "done", value };
	} catch (error) {
		return { status: "failed", error };
	}
}

function start(
	key: string,
	slot: Slot,
	run: (io: RunIo) => unknown,
	checkpoints: boolean,
): Promise<Outcome> {
	let done!: (o: Outcome) => void;
	const p = new Promise<Outcome>((resolve) => {
		done = resolve;
	});
	// Reserved before `run` starts: an activation of this key from inside it sees it pending.
	slot.inFlight = p;
	void settle(key, run, checkpoints).then((o) => {
		slot.inFlight = null;
		const next = slot.queued;
		slot.queued = null;
		if (next) {
			const q = start(key, slot, next.run, checkpoints);
			void q.then(next.resolve);
		} else slots.delete(key);
		tell();
		done(o);
	});
	return p;
}

function startEvery(
	key: string,
	run: (io: RunIo) => unknown,
): Promise<Outcome> {
	running.set(key, (running.get(key) ?? 0) + 1);
	tell();
	return settle(key, run, false).then((o) => {
		const left = (running.get(key) ?? 1) - 1;
		if (left) running.set(key, left);
		else running.delete(key);
		tell();
		return o;
	});
}

/**
 * Admits one activation. `single`: null while the key is pending (nothing is sent).
 * `latest`: one in flight and one queued, which a newer activation replaces.
 * `every`: always admitted, with no checkpoints, since parallel runs would share them.
 */
export function admit(
	key: string,
	concurrency: Concurrency,
	run: (io: RunIo) => unknown,
	opts: { checkpoints?: boolean } = {},
): Promise<Outcome> | null {
	if (concurrency === "every") return startEvery(key, run);
	const checkpoints = !!opts.checkpoints && concurrency === "single";
	let slot = slots.get(key);
	if (!slot) {
		slot = { inFlight: null, queued: null };
		slots.set(key, slot);
	}
	if (!slot.inFlight) {
		const p = start(key, slot, run, checkpoints);
		tell();
		return p;
	}
	if (concurrency === "single") return null;
	const replaced = slot.queued;
	const queued = new Promise<Outcome>((resolve) => {
		slot.queued = { run, resolve };
	});
	replaced?.resolve({ status: "superseded" });
	tell();
	return queued;
}

let refresh: (keys: readonly QueryKey[]) => Promise<unknown> = async () =>
	undefined;
/** The app's query client re-reads what an action's `refreshes` names (set in router.tsx). */
export function setActionRefresh(fn: typeof refresh): void {
	refresh = fn;
}
export const refreshReads = (keys: readonly QueryKey[]) => refresh(keys);

/** Forgets every slot and attempt: tests only. */
export function resetAdmission(): void {
	slots.clear();
	attempts.clear();
	running.clear();
	tell();
}
