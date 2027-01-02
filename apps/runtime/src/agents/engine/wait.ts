// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import * as clock from "./clock.js";

/**
 * A wait of `ms` on the app's clock; interrupting it clears its timer. An `idle` one is a deadline
 * that may never come due, so it does not keep Node running.
 */
export const wait = (ms: number, idle = false): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const timer = clock.setTimeout(() => resume(Effect.void), ms);
		if (idle) timer.unref();
		return Effect.sync(() => clock.clearTimeout(timer));
	});

/**
 * What `work` gives within `ms`, or what `late` gives or throws after that. `work` itself goes on:
 * only its owner can stop it, for one with an abort in `late`.
 */
export const inTime = <T, L>(
	ms: number,
	work: Promise<T>,
	late: () => L,
): Promise<T | L> =>
	Effect.runPromise(
		Effect.raceFirst(
			// A rejection of `work` rejects the answer with the same value.
			Effect.promise(() => work),
			Effect.map(wait(Math.max(0, ms)), late),
		),
	);
