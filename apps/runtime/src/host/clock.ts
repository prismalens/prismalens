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

import { clock } from "../agents/engine/index.js";

export const {
	clearInterval,
	clearTimeout,
	setInterval,
	setTimeout,
	sleep,
	useTimers,
} = clock;
