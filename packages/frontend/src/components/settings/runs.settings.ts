// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const runsRunWorkspaces = define.setting({
	id: "runs.runWorkspaces",
	page: "runs",
	label: "Run workspaces",
	sentence: "Where a run checks out the code, and what is kept.",
	also: "worktree checkout disk",
	nav: true,
});

export const runsDisk = define.setting({
	id: "runs.disk",
	page: "runs",
	label: "Disk",
	sentence: "Free space, and every run's workspace by size, with Remove.",
	also: "free space full disk worktree size remove",
	nav: true,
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
	description:
		"Where a new thread on a local git project works: its own worktree, or the project's checkout. The composer can pick otherwise per thread.",
	default: { value: "worktree" },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "newThreadsWorkIn" },
	sensitivity: "read",
});

export const runsWorkspaceMethod = define.setting({
	id: "runs.workspaceMethod",
	page: "runs",
	label: "Workspace method",
	sentence: "How a run checks out the code.",
	also: "worktree clone",
	description:
		"Worktree shares the project's git objects and is fast; Clone makes a full copy and uses more disk.",
	default: { value: "worktree" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "method" },
	sensitivity: "read",
});

export const runsWorkspaceLocation = define.setting({
	id: "runs.workspaceLocation",
	page: "runs",
	label: "Workspace location",
	sentence: "The folder run workspaces go in.",
	also: "folder disk location",
	description:
		"The folder run workspaces are made in. Unset is the worktrees folder in PrismaLens's app data.",
	default: { follows: "app data" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "location" },
	sensitivity: "private",
});

export const runsWorkspaceRetention = define.setting({
	id: "runs.workspaceRetention",
	page: "runs",
	label: "Keep workspaces",
	sentence: "How long a run's workspace is kept.",
	also: "retention keep delete",
	description:
		"How long a run's workspace stays on disk after the run; kept workspaces use disk until removed.",
	default: { value: "keep-until-resolved" },
	scope: "server",
	store: {
		kind: "settings",
		key: "runWorkspace.global",
		path: "retention.kind",
	},
	sensitivity: "read",
});

export const runsWorkspaceSetup = define.setting({
	id: "runs.workspaceSetup",
	page: "runs",
	label: "Setup commands",
	sentence: "Commands run in a new workspace before the agent starts.",
	also: "setup install command",
	description:
		"Commands per operating system run in a fresh workspace before the agent starts, such as installing dependencies.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "setup" },
	sensitivity: "private",
});

export const runsWorkspaceTeardown = define.setting({
	id: "runs.workspaceTeardown",
	page: "runs",
	label: "Teardown commands",
	sentence: "Commands run before a workspace is removed.",
	also: "teardown cleanup command",
	description:
		"Commands per operating system run before a workspace is removed.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "teardown" },
	sensitivity: "private",
});

export const runsWorkspaceCopyIn = define.setting({
	id: "runs.workspaceCopyIn",
	page: "runs",
	label: "Copy in",
	sentence: "Untracked files copied into each workspace.",
	also: "copy env files",
	description:
		"Paths copied from the project into each new workspace, such as env files git does not track; up to 50.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "copyIn" },
	sensitivity: "private",
});

export const runsWorkspaceSubmodules = define.setting({
	id: "runs.workspaceSubmodules",
	page: "runs",
	label: "Submodules",
	sentence: "Whether submodules are checked out.",
	also: "submodule",
	description:
		"Skip leaves submodules out; Top level or Recursive checks them out, which takes longer.",
	default: { value: "skip" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "submodules" },
	sensitivity: "read",
});

export const runsWorkspaceBranch = define.setting({
	id: "runs.workspaceBranch",
	page: "runs",
	label: "Workspace branch",
	sentence: "Whether a workspace is on a named branch.",
	also: "branch detached",
	description:
		"Detached checks out the commit; Named makes a branch for the run.",
	default: { value: "detached" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "branch" },
	sensitivity: "read",
});

export const runsWorkspaceBranchPrefix = define.setting({
	id: "runs.workspaceBranchPrefix",
	page: "runs",
	label: "Branch prefix",
	sentence: "What a thread's branch name starts with.",
	also: "branch name prefix feat",
	description:
		"Goes before the name of each branch PrismaLens makes, such as feat for feat/fix-login. Unset is pl.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "branchPrefix" },
	sensitivity: "read",
});
