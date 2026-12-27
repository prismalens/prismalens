// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).

/**
 * Why an ask refuses an answer, and who can give it (#1101 cat 5): the API's
 * refusal and the ask card's note read these same sentences.
 */
export const ASK_REFUSAL = {
	toolAsk:
		"Answer this on the computer running PrismaLens: one of its own tools asked.",
	secret:
		"Type secrets on the computer running PrismaLens, never on a paired device.",
	run: "A run cannot answer an ask; you answer it, from the thread.",
} as const;
export type AskRefusalReason = keyof typeof ASK_REFUSAL;
