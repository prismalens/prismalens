// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The package ships no types; only what the runtime calls is declared.
declare module "npm-install-checks" {
	/** Throws with code EBADPLATFORM when the manifest's os, cpu or libc rules out this machine. */
	export function checkPlatform(
		target: {
			os?: unknown;
			cpu?: unknown;
			libc?: unknown;
		},
		force?: boolean,
		environment?: { os?: string; cpu?: string; libc?: string },
	): void;
}
