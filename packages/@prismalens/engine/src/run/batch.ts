// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { JobAttachment, MessagePart } from "@prismalens/contracts";
import { commandOf, type Said } from "./origin.js";

/** What one record of a batch holds: a run of its texts, or one command. */
export type BatchPiece = Said & { attachments?: JobAttachment[] };

const JOIN = "\n\n";

/**
 * A batch that holds a command, as the pieces its turns carry, in order; null for any other
 * message. A placed file goes with the text it sits in, any other with the first text.
 */
export function batchPieces(batch: BatchPiece): BatchPiece[] | null {
	const parts = batch.parts ?? [];
	if (batch.asSent || parts.length < 2 || !parts.some((p) => commandOf(p)))
		return null;
	const runs: { start: number; parts: MessagePart[]; command: boolean }[] = [];
	let start = 0;
	for (const part of parts) {
		const command = !!commandOf(part);
		const last = runs.at(-1);
		if (last && !last.command && !command) last.parts.push(part);
		else runs.push({ start, parts: [part], command });
		start += part.text.length + JOIN.length;
	}
	const end = start - JOIN.length;
	const files = new Map<number, JobAttachment[]>();
	const unplaced = Math.max(
		0,
		runs.findIndex((r) => !r.command),
	);
	for (const { at, ...file } of batch.attachments ?? []) {
		const placed = at !== undefined && at <= end;
		const i = placed ? runs.filter((r) => r.start <= at).length - 1 : unplaced;
		const run = runs[i];
		if (!run) continue;
		const length = textOf(run.parts).length;
		files.set(i, [
			...(files.get(i) ?? []),
			placed ? { ...file, at: Math.min(at - run.start, length) } : file,
		]);
	}
	return runs.map((r, i) => pieceOf(batch, r.parts, files.get(i)));
}

/** The pieces a failed turn left, as one message again; it lists its parts, even one. */
export function joinPieces(
	batch: BatchPiece,
	pieces: readonly BatchPiece[],
): BatchPiece {
	const parts: MessagePart[] = [];
	const files: JobAttachment[] = [];
	let start = 0;
	for (const p of pieces) {
		for (const a of p.attachments ?? [])
			files.push(a.at === undefined ? a : { ...a, at: a.at + start });
		parts.push(
			...((p.parts ?? [{ origin: p.origin, text: p.text }]) as MessagePart[]),
		);
		start += p.text.length + JOIN.length;
	}
	return { ...pieceOf(batch, parts, files), parts };
}

const textOf = (parts: readonly MessagePart[]) =>
	parts.map((p) => p.text).join(JOIN);

function pieceOf(
	batch: BatchPiece,
	parts: MessagePart[],
	attachments: JobAttachment[] | undefined,
): BatchPiece {
	const [only, ...more] = parts;
	return {
		text: textOf(parts),
		...(only && !more.length
			? { origin: only.origin }
			: { origin: batch.origin, parts }),
		...(attachments?.length ? { attachments } : {}),
	};
}
