// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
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
 * Runs `work` once `first` has passed, then `ms` after each run ended, until the scope closes:
 * then `stopping` aborts and the close waits for a run under way, unless it is `letGo`.
 */
export const every = (
	ms: number,
	work: (stopping: AbortSignal) => Promise<unknown>,
	failed: (error: unknown) => void,
	{ first = ms, letGo = false } = {},
): Effect.Effect<void, never, Scope.Scope> =>
	Effect.gen(function* () {
		const stopping = new AbortController();
		const run = Effect.promise(() => work(stopping.signal).catch(failed));
		yield* wait(first, true).pipe(
			Effect.andThen(
				Effect.forever(
					Effect.andThen(
						letGo ? run : Effect.uninterruptible(run),
						wait(ms, true),
					),
				),
			),
			Effect.forkScoped({ startImmediately: true }),
		);
		// Added last, so it comes before the loop is waited for.
		yield* Effect.addFinalizer(() => Effect.sync(() => stopping.abort()));
	});
