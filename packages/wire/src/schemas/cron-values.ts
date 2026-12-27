// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).

/**
 * A thread's cron settings (#1334 L10), under `threads.list` `cron`.
 * `expiresDays`: an agent's recurring job switches itself off this long after it was made; a person's never does.
 */
export const CRON_DEFAULTS = {
	expiresDays: 30,
} as const;
export type CronSettings = { [K in keyof typeof CRON_DEFAULTS]: number };
