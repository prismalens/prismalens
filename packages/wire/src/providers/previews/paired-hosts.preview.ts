// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { definePreview } from "../preview.ts";

export const pairedHosts = definePreview({
	id: "paired-hosts",
	label: "Paired computers",
	sentence: "See and use the threads of your other computers from this one.",
	turnedOff: {
		says: "What is open to them ends at once. The computers stay paired, and work again when you turn this back on.",
	},
	leaves: {
		when: "a person uses two computers from one page, and loses either one, without help",
	},
});
