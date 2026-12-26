// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).

/**
 * A thread's cron limits (#1334 L10): settings under `threads.list` `cron`, with these
 * defaults. `jobs`: held at once; `minGapMinutes`: least time between two fires of one job;
 * `expiresDays`: an agent's recurring job switches itself off this long after it was made; a person's never does.
 */
export const CRON_LIMIT_DEFAULTS = {
	jobs: 50,
	minGapMinutes: 5,
	expiresDays: 30,
} as const;
/** What each cron limit accepts. */
export const CRON_LIMIT_RANGES = {
	jobs: { min: 1, max: 200 },
	minGapMinutes: { min: 1, max: 1440 },
	expiresDays: { min: 1, max: 365 },
} as const;
export type CronLimits = { [K in keyof typeof CRON_LIMIT_DEFAULTS]: number };
/** `pl_cron_create` is refused when the user has not written in the thread for this long. */
export const CRON_USER_QUIET_DAYS = 7;
export const CRON_PROMPT_MAX = 4000;
export const CRON_NAME_MAX = 120;
/** Fire records kept per job. */
export const CRON_FIRES_KEPT = 100;
