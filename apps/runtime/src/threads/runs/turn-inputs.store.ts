// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { TurnInput } from "../../store/index.js";
import { read, write } from "../../store/query.js";
import * as Work from "../../store/work.js";
import { ThreadGone } from "./thread-events.store.js";

/** What each prompt sent the agent, redacted by the engine (#1166). */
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
		write((db) => db.turnInput.create({ data: { ...input, threadId } })).pipe(
			Work.map(() => undefined),
			Work.whenViolated("foreignKey", () => new ThreadGone({ threadId })),
		),

	/** One stored prompt of the thread; null when none was recorded. */
	one: (threadId: string, id: string): Work.Read<TurnInput | null> =>
		read((db) => db.turnInput.findFirst({ where: { id, threadId } })),
};
