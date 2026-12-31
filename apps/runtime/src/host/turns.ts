// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import * as Scheduler from "effect/Scheduler";
import * as Semaphore from "effect/Semaphore";

/** Effect hands a turn on through `setImmediate`, a trip round the event loop for every one that waits. */
const scheduler = new Scheduler.MixedScheduler("async", (run) => {
	let due = true;
	queueMicrotask(() => {
		if (due) run();
	});
	return () => {
		due = false;
	};
});

/** Runs `work` once everything asked for before it has ended, whether that worked or failed. */
export interface Turns {
	<T>(work: () => T | Promise<T>): Promise<T>;
	/** Resolves once everything asked for so far has ended. */
	idle(): Promise<void>;
}

/** Work that runs one at a time, in the order it is asked for. Not re-entrant. */
export function oneAtATime(): Turns {
	const turn = Semaphore.makeUnsafe(1);
	const run = <T>(work: () => T | Promise<T>): Promise<T> =>
		new Promise((resolve, reject) => {
			Effect.runFork(
				turn.withPermit(
					// Never in the caller's own stack, even when nothing is ahead of it.
					Effect.promise(() =>
						Promise.resolve().then(work).then(resolve, reject),
					),
				),
				{ scheduler },
			);
		});
	return Object.assign(run, { idle: () => run(() => {}) });
}

/** Work with one key runs one at a time, in the order it is asked for; other keys don't wait. */
export function oneAtATimePerKey(): <T>(
	key: string,
	work: () => T | Promise<T>,
) => Promise<T> {
	const lines = new Map<string, { turns: Turns; asked: number }>();
	return async (key, work) => {
		const line = lines.get(key) ?? { turns: oneAtATime(), asked: 0 };
		lines.set(key, line);
		line.asked++;
		try {
			return await line.turns(work);
		} finally {
			if (--line.asked === 0) lines.delete(key);
		}
	};
}
