// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";

/** Removing keeps what was removed for a while; `undo` names it to the route that puts it back. */
export const RestoreRemovedSchema = z.object({ undo: z.string().uuid() });

export const RESTORE_ERRORS = {
	/** Restored already, too old, or the app restarted since: nothing was written. */
	UNDO_ENDED: {
		status: 409,
		message: "It was removed too long ago to undo. Add it again.",
	},
} as const;
