// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	capitalTerm,
	type GitState,
	type PrHost,
	prHostTerms,
	prLabel,
} from "@prismalens/wire";
import {
	ArchiveRestore,
	ArrowUpFromLine,
	GitBranchPlus,
	GitCommitHorizontal,
	GitMerge,
	GitPullRequest,
	GitPullRequestCreate,
	PanelRightOpen,
	RefreshCw,
	Wrench,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import {
	type FolderOpener,
	openFolderRow,
	openInRow,
	openTerminalRow,
} from "@/components/kit/folder-opener";
import type { BoxBlockId } from "../box/box-blocks";
import type { GitAction } from "./git-action";

type DetailsState =
	| GitAction
	| "running"
	| "opens"
	| "terminal"
	/** Which chip over the message box a menu is for, and that it has words to copy. */
	| "commands"
	| "watches"
	| "plan"
	| "copies"
	/** What a section of the details box holds, and where it can move. */
	| "inProject"
	| "hasPath"
	| "context"
	| "section"
	| "lastSection"
	| "canUp"
	| "canDown"
	| "changedBox"
	/** A project's script, whether it runs, and that this person may change it. */
	| "script"
	| "scriptRunnable"
	| "scriptRunning"
	| "ownScript";

export type DialogAction =
	"publish" | "commit" | "createBranch" | "push" | "branchAndPush" | "createPr";
export interface DetailsCtx {
	perform?: (
		action: "compare" | "restore" | "update" | "conflicts" | "markReady",
	) => void;
	base?: string;
	gitDialog?: (action: DialogAction) => void;
	branch: string | null;
	/** The worktree's git state and what its git actions ask the agent. */
	git?: GitState | null;

	/** Reads the diff and the change request's checks again. */
	reread?: () => void;
	/** The code host whose words name the PR or MR. */
	host: PrHost;
	pr?: { number: number; repo: string };

	ask: (text: string, edit?: boolean) => void;
	openPr: () => void;
	/** Its folder on this computer; absent where it can't open here. */
	folder?: FolderOpener | undefined;
	/** The branch a detached worktree takes, and whether it can then be pushed (#1176 F2). */
	newBranch?: { name: string; pushable: boolean; repo?: string };
	/** One chip over the message box: `copy` is the newest command, or the plan as a list. */
	over?: { show: () => void; copy?: string; unwatchAll?: () => void };
	/** A section of the details box, and which of them show. */
	box?: {
		openProject?: () => void;
		path?: string;
		openUsage?: () => void;
		whatFills?: () => void;
		move?: (by: -1 | 1) => void;
		shows: (id: BoxBlockId) => boolean;
		toggle: (id: BoxBlockId) => void;
		reset: () => void;
	};
	script?: {
		command: string;
		/** Runs it, or shows its terminal while it runs. */
		press: () => void;
		stop: () => void;
		edit: () => void;
		remove: () => void;
		/** Its place among the project's own, where the page offers it. */
		move?: (by: -1 | 1) => void;
	};
	/** An app command this project does without, on the project's page. */
	appScript?: { id: string; putBack: () => Promise<unknown> };
	facts: Facts<DetailsState>;
}

/** The details object: the context its actions run with and the states they test. */
export const detailsObject = defineObject<DetailsCtx, DetailsState>("details");

const prOf = (c: DetailsCtx) =>
	c.pr
		? `${prLabel(c.host, c.pr.number)} (${c.pr.repo})`
		: "the change request";

const waitForTurn = (f: Facts<DetailsState>) =>
	f.is?.running ? "Wait for the turn to finish or stop it first." : false;
export const detailsPublish = defineAction({
	id: "details.publish",
	executor: "app",
	label: "Publish",
	icon: ArrowUpFromLine,
	when: (f) => !!f.is?.publish,
	disabled: waitForTurn,
	run: (c) => c.gitDialog?.("publish"),
});
export const detailsCommit = defineAction({
	id: "details.commit",
	executor: "app",
	label: "Commit",
	icon: GitCommitHorizontal,
	when: (f) => !!f.is?.commit,
	disabled: waitForTurn,
	run: (c) => c.gitDialog?.("commit"),
});
export const detailsCreateBranch = defineAction({
	id: "details.createBranch",
	executor: "app",
	label: "Create branch",
	icon: GitBranchPlus,
	when: (f) => !!f.is?.createBranch,
	disabled: waitForTurn,
	run: (c) => c.gitDialog?.("createBranch"),
});
export const detailsPush = defineAction({
	id: "details.push",
	label: "Push",
	icon: ArrowUpFromLine,
	when: (f) => !!f.is?.push,
	executor: "app",
	disabled: waitForTurn,
	run: (c) => c.gitDialog?.("push"),
});

export const detailsCreatePr = defineAction({
	id: "details.createPr",
	label: (c) => `Create ${prHostTerms(c.host).short}`,
	icon: GitPullRequestCreate,
	when: (f) => !!f.is?.createPr,
	executor: "app",
	disabled: waitForTurn,
	run: (c) => c.gitDialog?.("createPr"),
});

const fixPrompt = (c: DetailsCtx) =>
	`${capitalTerm(prHostTerms(c.host).checks)} fail on ${prOf(c)}. Find the cause, fix it on this branch and push.`;

export const detailsFixChecks = defineAction({
	id: "details.fixChecks",
	executor: "agent",
	label: (c) => `Ask the agent to fix ${prHostTerms(c.host).checks}`,
	icon: Wrench,
	when: (f) => !!f.is?.fixChecks,
	run: (c) => c.ask(fixPrompt(c)),
});

export const detailsEditChecks = defineAction({
	id: "details.editChecks",
	executor: "agent",
	label: "Edit first",
	icon: Wrench,
	when: (f) => !!f.is?.fixChecks,
	run: (c) => c.ask(fixPrompt(c), true),
});

export const detailsResolveConflicts = defineAction({
	id: "details.resolveConflicts",
	executor: "app",
	label: "Resolve conflicts",
	icon: GitMerge,
	when: (f) => !!f.is?.resolveConflicts,
	disabled: waitForTurn,
	run: (c) => c.perform?.(c.git?.state === "conflict" ? "conflicts" : "update"),
});
export const detailsUpdate = defineAction({
	id: "details.update",
	executor: "app",
	label: (c) => "Update from " + (c.base ?? "main"),
	icon: GitMerge,
	when: (f) => !!f.is?.update,
	disabled: waitForTurn,
	run: (c) => c.perform?.("update"),
});
export const detailsCompare = defineAction({
	id: "details.compare",
	executor: "app",
	label: "Compare",
	icon: RefreshCw,
	when: (f) => !!f.is?.compare,
	disabled: waitForTurn,
	run: (c) => c.perform?.("compare"),
});
export const detailsRestoreBranch = defineAction({
	id: "details.restoreBranch",
	executor: "app",
	label: "Restore branch",
	icon: ArchiveRestore,
	when: (f) => !!f.is?.restoreBranch,
	disabled: waitForTurn,
	run: (c) => c.perform?.("restore"),
});

export const detailsReread = defineAction({
	id: "details.reread",
	label: "Re-read diff and checks",
	icon: RefreshCw,
	when: (f) => !!f.is?.reread,
	run: (c) => c.reread?.(),
});

export const detailsMarkReady = defineAction({
	id: "details.markReady",
	executor: "app",
	disabled: waitForTurn,
	label: "Mark ready",
	icon: GitPullRequest,
	when: (f) => !!f.is?.markReady,
	run: (c) => c.perform?.("markReady"),
});

export const detailsViewPr = defineAction({
	id: "details.viewPr",
	label: (c) => `View ${prHostTerms(c.host).short}`,
	icon: PanelRightOpen,
	when: (f) => !!f.is?.viewPr,
	run: (c) => c.openPr(),
});

export const detailsBranchAndPush = defineAction({
	id: "details.branchAndPush",
	label: (c) =>
		c.newBranch?.pushable ? "Create branch and push" : "Create branch",
	icon: GitBranchPlus,
	when: (f) => !!f.is?.branchAndPush,
	executor: "app",
	disabled: waitForTurn,
	run: (c) =>
		c.gitDialog?.(c.newBranch?.pushable ? "branchAndPush" : "createBranch"),
});

export const detailsOpenFolder = defineAction({
	id: "details.openFolder",
	...openFolderRow,
});
export const detailsOpenIn = defineAction({
	id: "details.openIn",
	...openInRow,
});
export const detailsOpenTerminal = defineAction({
	id: "details.openTerminal",
	...openTerminalRow,
});
