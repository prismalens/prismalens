// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { definePreview } from "../preview.ts";

export const sidewaysQuestions = definePreview({
	id: "sideways-questions",
	label: "One question at a time",
	sentence:
		"An agent's questions show one at a time, and you type your own answer in the message box.",
	turnedOff: {
		says: "All of a request's questions show at once. Answers you typed but didn't send don't show.",
	},
	leaves: {
		when: "a person answers several questions on a real phone without help",
	},
});
