// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The exit code an update restart asks for (#724). `main.ts` raises the
 * stop signal again once all is closed, which a service manager reads as a clean stop and
 * never restarts; that stop, and the forced exit of a shutdown
 * that hangs, exit with this code instead.
 */
let requested: number | null = null;

export function requestRestartExit(code: number | null): void {
	requested = code;
}

export function restartExitCode(): number | null {
	return requested;
}

/**
 * What a stop exits with, or null to die by its signal. A stop that failed never reads as
 * success; a code that asks for a restart is kept, or the new version would never start.
 */
export function stopExitCode(failed: boolean): number | null {
	return requested || (failed ? 1 : requested);
}
