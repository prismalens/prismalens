// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A touch screen, where moving focus into a text box raises the keyboard. */
export const coarsePointer = (): boolean =>
	!!globalThis.matchMedia?.("(pointer: coarse)").matches;
