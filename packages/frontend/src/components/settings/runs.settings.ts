// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const runsDisk = define.setting({
	id: "runs.disk",
	page: "runs",
	group: "Disk",
	order: 1,
	label: "Disk",
	sentence: "Free space, and every run's workspace by size, with Remove.",
	also: "free space full disk worktree size remove",
	nav: true,
});

/** Where a new thread on a local git project works unless its composer picks otherwise. */
export const runsNewThreadsWorkIn = define.setting({
	id: "runs.newThreadsWorkIn",
	page: "threads",
	group: "New threads",
	anchor: "runs-work-in-row",
	label: "Threads work in",
	sentence:
		"Where a new thread on a local git project works. The composer can pick otherwise.",
	also: "worktree checkout local folder default composer",
	description:
		"Where a new thread on a local git project works: its own worktree, or the project's checkout. The composer can pick otherwise per thread.",
	default: { value: "worktree" },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "newThreadsWorkIn" },
	sensitivity: "read",
	options: [
		{ value: "worktree", label: "New worktree" },
		{ value: "checkout", label: "My checkout" },
	],
	overriddenBy: "thread",
});

export const runsWorkspaceMethod = define.setting({
	id: "runs.workspaceMethod",
	page: "runs",
	group: "Checkout",
	order: 1,
	label: "Workspace method",
	sentence: "How a run checks out the code.",
	also: "worktree clone",
	description:
		"Worktree shares the project's git objects and is fast; Clone makes a full copy and uses more disk.",
	default: { value: "worktree" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "method" },
	sensitivity: "read",
	options: [
		{ value: "worktree", label: "Worktree of your repo" },
		{ value: "clone", label: "Clone of your repo" },
	],
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceLocation = define.setting({
	id: "runs.workspaceLocation",
	page: "runs",
	group: "Checkout",
	order: 2,
	label: "Workspace location",
	sentence: "The folder run workspaces go in.",
	also: "folder disk location",
	description:
		"The folder run workspaces are made in. Unset is the worktrees folder in PrismaLens's app data.",
	default: { follows: "app data" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "location" },
	sensitivity: "private",
	control: { kind: "text", placeholder: "App data", mono: true },
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceRetention = define.setting({
	id: "runs.workspaceRetention",
	page: "runs",
	group: "After a run",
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
		path: "retention",
	},
	sensitivity: "read",
	control: { kind: "own" },
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceSetup = define.setting({
	id: "runs.workspaceSetup",
	page: "runs",
	group: "Commands",
	order: 1,
	label: "Setup commands",
	sentence: "Commands run in a new workspace before the agent starts.",
	also: "setup install command",
	description:
		"Commands per operating system run in a fresh workspace before the agent starts, such as installing dependencies.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "setup" },
	sensitivity: "private",
	control: { kind: "own", wide: true },
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceTeardown = define.setting({
	id: "runs.workspaceTeardown",
	page: "runs",
	group: "Commands",
	order: 2,
	label: "Teardown commands",
	sentence: "Commands run before a workspace is removed.",
	also: "teardown cleanup command",
	description:
		"Commands per operating system run before a workspace is removed.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "teardown" },
	sensitivity: "private",
	control: { kind: "own", wide: true },
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceCopyIn = define.setting({
	id: "runs.workspaceCopyIn",
	page: "runs",
	group: "Checkout",
	order: 7,
	label: "Copy in",
	sentence: "Untracked files copied into each workspace.",
	also: "copy env files",
	description:
		"Paths copied from the project into each new workspace, such as env files git does not track; up to 50.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "copyIn" },
	sensitivity: "private",
	control: { kind: "own", wide: true },
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceSubmodules = define.setting({
	id: "runs.workspaceSubmodules",
	page: "runs",
	group: "Checkout",
	order: 6,
	label: "Submodules",
	sentence: "Whether submodules are checked out.",
	also: "submodule",
	description:
		"Skip leaves submodules out; Top level or Recursive checks them out, which takes longer.",
	default: { value: "skip" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "submodules" },
	sensitivity: "read",
	options: [
		{ value: "skip", label: "Skip" },
		{ value: "top-level", label: "Top level" },
		{ value: "recursive", label: "Recursive" },
	],
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceBranch = define.setting({
	id: "runs.workspaceBranch",
	page: "runs",
	group: "Checkout",
	order: 4,
	label: "Workspace branch",
	sentence: "Whether a workspace is on a named branch.",
	also: "branch detached",
	description:
		"Detached checks out the commit; Named makes a branch for the run.",
	default: { value: "detached" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "branch" },
	sensitivity: "read",
	options: [
		{ value: "detached", label: "Detached" },
		{ value: "named", label: "Named for its thread" },
	],
	hostOnly: true,
	overriddenBy: "project",
});

export const runsWorkspaceBranchPrefix = define.setting({
	id: "runs.workspaceBranchPrefix",
	page: "runs",
	group: "Checkout",
	order: 5,
	label: "Branch prefix",
	sentence: "What a thread's branch name starts with.",
	also: "branch name prefix feat",
	description:
		"Goes before the name of each branch PrismaLens makes, such as feat for feat/fix-login. Unset is pl.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.global", path: "branchPrefix" },
	sensitivity: "read",
	control: { kind: "text", placeholder: "pl", mono: true, max: 60 },
	hostOnly: true,
	overriddenBy: "project",
});

/** Where a git URL is cloned once (#925); one copy serves every project, so no project sets its own. */
export const runsCopiesLocation = define.setting({
	id: "runs.copiesLocation",
	page: "runs",
	group: "Checkout",
	order: 3,
	anchor: "run-workspace-copies",
	label: "Copies of git URLs",
	sentence: "The folder a git URL is cloned into, once.",
	also: "clone folder cache",
	description:
		"A git URL is cloned once into this folder and fetched after that. Changing it clones each URL again on its next run; old copies go once nothing uses them.",
	default: { follows: "app data" },
	scope: "server",
	store: { kind: "settings", key: "runWorkspace.copies", path: "location" },
	sensitivity: "private",
	control: { kind: "text", placeholder: "App data", mono: true },
	hostOnly: true,
});

export const runsRemovals = define.setting({
	id: "runs.removals",
	page: "runs",
	group: "Disk",
	order: 2,
	anchor: "run-workspace-removals",
	label: "Recent removals",
	sentence: "Which workspaces were removed or kept, and why.",
	also: "history deleted worktree",
	nav: true,
});
