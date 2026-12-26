// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Why this browser cannot open a terminal, then what to do. */
export const TERMINAL_WHY = {
	"not-host": {
		why: "The terminal opens only on the host.",
		next: "Open PrismaLens on that machine, or use Copy on any command.",
	},
	"no-key": {
		why: "This browser has no terminal key.",
		next: "Run pl pair --operator on the host and open its link here.",
	},
	unsupported: {
		why: "The terminal module did not load here.",
		next: "Use Copy on any command instead.",
	},
} as const satisfies Record<string, { why: string; next: string }>;

export type TerminalRefusal = keyof typeof TERMINAL_WHY;

export const TERMINAL_REFUSALS = Object.keys(TERMINAL_WHY) as TerminalRefusal[];
