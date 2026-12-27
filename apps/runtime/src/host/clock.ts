// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The one door to the wall clock and to timers in API product code (#1154), so a test that fakes
// time controls all of it. Timers are the engine's door, so one useTimers reaches both (#1334);
// each call reads its source at call time, never capturing it at import.
// Biome's `no-direct-clock` rule forbids the direct calls everywhere else.

/** Epoch milliseconds. */
export const now = (): number => Date.now();

/** The current instant as a new `Date`. */
export const date = (): Date => new Date();

/**
 * `lru-cache` options for an entry that is gone once `ms` have passed on `at`. The library
 * expires only past its ttl, and reads a start of 0 as no ttl, hence the two offsets.
 */
export const expiresAfter = (ms: number, at: () => number = now) => ({
	ttl: ms - 1,
	ttlResolution: 0,
	perf: { now: () => at() + 1 },
});

import { clock } from "../agents/engine/index.js";

export const {
	clearInterval,
	clearTimeout,
	setInterval,
	setTimeout,
	sleep,
	useTimers,
} = clock;
