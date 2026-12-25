// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { definePreview } from "../preview.ts";

export const messageQueue = definePreview({
	id: "message-queue",
	label: "Message queue",
	sentence:
		"Messages sent while an agent works wait in one line, in order. Stop holds them until you press Continue.",
	turnedOff: {
		says: "Messages that already wait are still sent. A stopped thread stays stopped until you press Continue.",
	},
	leaves: {
		when: "Every message says whether its agent got it, also after a crash.",
	},
});
