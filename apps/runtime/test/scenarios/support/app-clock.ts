// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import FakeTimers from "@sinonjs/fake-timers";
import { clock } from "../../../src/agents/engine/index.js";

type AppTimers = NonNullable<Parameters<typeof clock.useTimers>[0]>;

/**
 * A fake clock for the app's own timers only: the turn limit, the prompt timeout, the Stop grace
 * and the ask windows arm through the engine's door (#1334). Node, Prisma and the test's own
 * waits keep the real global timers, so a database write never sees time jump under it.
 * `Date` stays real, so no lease or row reads as a quarter hour old.
 */
export interface AppClock {
	/** Moves the app's timers `ms` forward, running what falls due and the work it starts. */
	tick(ms: number): Promise<void>;
	/** App timers armed and not yet fired. */
	pending(): number;
	/** Hands the app the real timers back. */
	restore(): void;
}

/** Real time keeps flowing at its own pace, as `shouldAdvanceTime` does for `vi.useFakeTimers`. */
export function installAppClock(): AppClock {
	const timers = {
		setTimeout: globalThis.setTimeout,
		clearTimeout: globalThis.clearTimeout,
		setInterval: globalThis.setInterval,
		clearInterval: globalThis.clearInterval,
		Date: globalThis.Date,
		// `tickAsync` exists only when the target has a Promise.
		Promise: globalThis.Promise,
		performance: globalThis.performance,
	};
	const fake = FakeTimers.withGlobal(timers).install({
		toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
		shouldAdvanceTime: true,
		// The app armed some timers before this install; clearing one through the door must cancel it.
		shouldClearNativeTimers: true,
	});
	clock.useTimers({
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval,
	} as unknown as AppTimers);
	return {
		tick: async (ms) => {
			await fake.tickAsync(ms);
		},
		pending: () => fake.countTimers(),
		restore: () => {
			clock.useTimers(null);
			fake.uninstall();
		},
	};
}
