// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const addAgent = define.feature({
	id: "add-agent",
	label: "Add agent",
	none: {
		surfaces:
			"It is a dialog, not an object with a menu; the palette and the agent list open it.",
		notifications:
			"Not yet: an install outcome shows in Settings, on Agents and About, and raises no notice (#1557).",
	},
	removal:
		"Removing PrismaLens's copy of an agent deletes only its managed files; sign-ins and history stay.",
});

export const pullRequests = define.feature({
	id: "pull-requests",
	label: "Pull requests",
	none: {
		notifications:
			"Not yet: the Pull requests group has a policy but no notice of its own.",
		cli: "A pull request belongs to a thread, which the app shows; pl runs and checks the install.",
	},
	removal:
		"Removing the project hides its threads and their updates; the pull request stays open on the git host.",
});

export const worktrees = define.feature({
	id: "worktrees",
	label: "Worktrees",
	none: {
		notifications:
			"Not yet: the Projects group has a policy but no notice of its own.",
	},
	removal:
		"A clean, pushed worktree is removed; one with local changes or unpushed commits is kept and listed by pl doctor.",
});
