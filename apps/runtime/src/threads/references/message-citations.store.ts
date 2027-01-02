// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { write } from "../../store/query.js";
import * as Work from "../../store/work.js";

/** The `message_citations` table. */
export const MessageCitations = {
	/** Forgets what the thread's messages cite: a rerun writes new messages where the old ones were (#1195). */
	clearFrom: (threadId: string): Work.Write<void> =>
		write((db) =>
			db.messageCitation.deleteMany({ where: { sourceThreadId: threadId } }),
		).pipe(Work.asVoid),
};
