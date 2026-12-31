// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The one door to the timers the app arms, engine and API (#1154, #1334). A test hands it a fake
// clock with useTimers, so Prisma and Node keep real timers; a global fake expired Prisma's
// transaction timers mid-write. Read at call time, so a test's swap reaches every caller.

export type AppTimers = {
	setTimeout: typeof globalThis.setTimeout;
	clearTimeout: typeof globalThis.clearTimeout;
	setInterval: typeof globalThis.setInterval;
	clearInterval: typeof globalThis.clearInterval;
};

let source: AppTimers | null = null;
const timers = (): AppTimers => source ?? globalThis;

/** The timers every app timer uses from now on; null restores the globals. */
export function useTimers(next: AppTimers | null): void {
	source = next;
}

export const setTimeout = (
	...args: Parameters<typeof globalThis.setTimeout>
): ReturnType<typeof globalThis.setTimeout> => timers().setTimeout(...args);

export const clearTimeout = (
	...args: Parameters<typeof globalThis.clearTimeout>
): void => timers().clearTimeout(...args);

export const setInterval = (
	...args: Parameters<typeof globalThis.setInterval>
): ReturnType<typeof globalThis.setInterval> => timers().setInterval(...args);

export const clearInterval = (
	...args: Parameters<typeof globalThis.clearInterval>
): void => timers().clearInterval(...args);

/** Resolves after `ms`. */
export const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => {
		timers().setTimeout(resolve, ms);
	});
