// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { definePreview } from "../preview.ts";

export const chooseRepositories = definePreview({
	id: "choose-repositories",
	label: "Choose repositories",
	sentence:
		"On a project with several repositories, pick which ones a new thread opens and the branch each new worktree starts from.",
	turnedOff: {
		says: "Threads you started keep their repositories. New threads open the ones you chose last.",
	},
	leaves: {
		when: "Its look is approved, and a thread has started on chosen branches in a real project of several repositories.",
	},
});
