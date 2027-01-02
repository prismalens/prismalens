// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { write } from "../../store/query.js";
import * as Work from "../../store/work.js";
import type { OwedPush } from "./push-outbox.js";

export const PushOutbox = {
	/** Owes each push: joined into the write that causes them, so a rolled-back cause owes nothing. */
	owe: (owed: readonly OwedPush[]): Work.Write<void> =>
		write((db) =>
			db.pushOutbox.createMany({
				data: owed.map(({ kind, threadId, askId }) => ({
					kind,
					threadId,
					...(askId ? { askId } : {}),
				})),
			}),
		).pipe(Work.map(() => undefined)),
};
