// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { definePreview } from "../preview.ts";

export const connectedApps = definePreview({
	id: "connected-apps",
	label: "Connected apps",
	sentence: "Let another app on this computer start threads and read them.",
	turnedOff: {
		says: "Apps are cut off at once, and work again when you turn this back on. Threads they started stay.",
	},
	leaves: { when: "a person connects two different apps without help" },
});
