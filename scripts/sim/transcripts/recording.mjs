// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * @typedef {Record<string, any>} SourceItem
 * @typedef {{ thread: { id: string, title: string, agent?: string, model?: string | null, createdAt: string, updatedAt: string }, runs: { id: string, status: string }[], items: SourceItem[], children: Record<string, SourceItem[]> }} SourceThread
 * @typedef {{ at: number, on?: string, update?: Record<string, any>, ask?: { toolCall: Record<string, any>, answer: "approve" | "deny" | null, waitMs: number }, elicit?: { message: string, requestedSchema: Record<string, any>, answer: Record<string, any> | null, waitMs: number } }} Frame
 * @typedef {{ message: string, startedAt: string, end: "end_turn" | "cancelled" | { error: { code: number, message: string } }, frames: Frame[] }} RecordedTurn
 * @typedef {{ name: string, title: string, prompt: string, agent?: string, replay: RecordedTurn[] }} Recording
 */

/** @returns {{ recording: Recording, skipped: Record<string, number> }} */
export function toRecording(/** @type {SourceThread} */ _source) {
	throw new Error("not implemented");
}

export const STATES = [
	"tools",
	"output",
	"subagent",
	"ask",
	"question",
	"failed",
	"stopped",
];

/** @returns {{ turn: number, frame: number } | null} */
export function findPoint(
	/** @type {Recording} */ _recording,
	/** @type {string} */ _state,
) {
	throw new Error("not implemented");
}
