// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const runsRunWorkspaces = define.setting({
	id: "runs.runWorkspaces",
	page: "runs",
	label: "Run workspaces",
	sentence: "Where a run checks out the code, and what is kept.",
	also: "worktree checkout disk",
});

export const runsDisk = define.setting({
	id: "runs.disk",
	page: "runs",
	label: "Disk",
	sentence: "Free space, and every run's workspace by size, with Remove.",
	also: "free space full disk worktree size remove",
});

/** Where a new thread on a local git project works unless its composer picks otherwise. */
export const runsNewThreadsWorkIn = define.setting({
	id: "runs.newThreadsWorkIn",
	page: "runs",
	anchor: "runs-work-in-row",
	label: "New threads work in",
	sentence:
		"Where a new thread on a local git project works. The composer can pick otherwise.",
	also: "worktree checkout local folder default composer",
});
