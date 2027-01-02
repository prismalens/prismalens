// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { TurnInput } from "../../store/index.js";
import { read, write } from "../../store/query.js";
import * as Work from "../../store/work.js";
import { ThreadGone } from "../threads.store.js";

/** The `turn_inputs` table: what each prompt sent the agent, redacted by the engine (#1166). */
export const TurnInputs = {
	/** Keeps one prompt's body; `parts` is its JSON text. Fails when the thread is gone. */
	record: (
		threadId: string,
		input: {
			id: string;
			seq: number;
			attempt: number;
			chars: number;
			parts: string;
		},
	): Work.Write<void, ThreadGone> =>
		// Each column by name: a spread would let a key the table does not have through the types.
		write((db) =>
			db.turnInput.create({
				data: {
					id: input.id,
					threadId,
					seq: input.seq,
					attempt: input.attempt,
					chars: input.chars,
					parts: input.parts,
				},
			}),
		).pipe(
			Work.whenViolated("foreignKey", () => new ThreadGone({ threadId })),
			Work.asVoid,
		),

	/** Deletes every prompt stored for the thread. */
	clear: (threadId: string): Work.Write<void> =>
		write((db) => db.turnInput.deleteMany({ where: { threadId } })).pipe(
			Work.asVoid,
		),

	/** One stored prompt of the thread; null when none was recorded. */
	one: (threadId: string, id: string): Work.Read<TurnInput | null> =>
		read((db) => db.turnInput.findFirst({ where: { id, threadId } })),
};
