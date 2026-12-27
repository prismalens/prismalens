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
