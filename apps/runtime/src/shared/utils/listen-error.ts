// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The service takes its port from its unit, so `--port` on a run doesn't move it. */
export const MOVE_SERVICE =
	"move the service with: pl service install --port <number>";

/** Why the server can't listen on a taken port, and what to do about it where it was started. */
export function portTakenText(
	port: number,
	host: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const taken = `Port ${port} on ${host} is already in use.`;
	if (env.PRISMALENS_SERVICE === "1")
		return `${taken} Stop what uses it, or ${MOVE_SERVICE}`;
	if (env.PRISMALENS_RUN_MODE === "electron")
		return `${taken} Press Restart to try again or to pick a free port.`;
	return `${taken} Specify a different port with --port or PRISMALENS_PORT.`;
}

/**
 * Returns true if the given error represents an EADDRINUSE socket bind error.
 * (#237)
 */
export function isEaddrinuseError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) {
		return false;
	}
	const err = error as { code?: unknown; message?: unknown };
	return (
		err.code === "EADDRINUSE" ||
		(typeof err.message === "string" && err.message.includes("EADDRINUSE"))
	);
}
