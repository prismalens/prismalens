// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Why this browser cannot open a terminal, what to do, and the why in three words for a menu row. */
export const TERMINAL_WHY = {
	"not-host": {
		why: "The terminal opens only on the host.",
		next: "Open PrismaLens on that machine, or use Copy on any command.",
		short: "Only on the host",
	},
	"no-key": {
		why: "This browser has no terminal key.",
		next: "Run pl pair --operator on the host and open its link here.",
		short: "No terminal key",
	},
	unsupported: {
		why: "The terminal module did not load here.",
		next: "Use Copy on any command instead.",
		short: "Did not load",
	},
} as const satisfies Record<
	string,
	{ why: string; next: string; short: string }
>;
