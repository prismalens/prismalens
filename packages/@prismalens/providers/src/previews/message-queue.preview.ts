// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { definePreview } from "../preview.ts";

export const messageQueue = definePreview({
	id: "message-queue",
	label: "Message queue",
	sentence:
		"Messages sent while an agent works wait in one line, in order; Stop pauses the line until you resume it.",
	turnedOff: {
		says: "Messages already queued are still sent. A paused thread stays paused until you resume it.",
	},
	leaves: {
		when: "Every message says whether its agent got it, also after a crash.",
	},
});
