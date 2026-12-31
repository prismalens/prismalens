// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What woke the agent (#1020). The shell shows every kind in the same slots;
 * a new kind is one entry here and nothing else.
 */
export type TriggerKind = "you" | "schedule";

export const TRIGGER_WORD: Record<TriggerKind, string> = {
	you: "Started by you",
	schedule: "Started by a schedule",
};
