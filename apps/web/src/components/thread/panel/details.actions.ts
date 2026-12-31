// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	capitalTerm,
	type EditorId,
	type GitState,
	type PrHost,
	prHostTerms,
	prLabel,
} from "@prismalens/wire";
import {
	ArchiveRestore,
	ArrowUpFromLine,
	FileCodeCorner,
	FolderOpen,
	GitBranchPlus,
	GitCommitHorizontal,
	GitMerge,
	GitPullRequest,
	GitPullRequestCreate,
	Lock,
	PanelRightOpen,
	RefreshCw,
	Wrench,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { TerminalSign } from "@/components/kit/signs";
import type { BoxBlockId } from "../box/box-blocks";
import type { GitAction } from "./git-action";

/** Where the folder opens: an editor on this computer's PATH, or its file manager. */
export type EditorChoice = EditorId | "system";
type DetailsState =
	| GitAction
	| "running"
	| "folder"
	| "terminal"
	| "notOwner"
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
	| "ownScript"
	| `has.${EditorId}`;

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
	openFolder: () => void;
	openTerminal: () => void;
	/** The branch a detached worktree takes, and whether it can then be pushed (#1176 F2). */
	newBranch?: { name: string; pushable: boolean; repo?: string };
	/** Opens the folder on the host: in an editor, its file manager, or its saved default. */
	opener?: {
		os: "windows" | "macos" | "linux" | "other";
		owner: boolean;
		open: (e?: EditorChoice) => void;
	};
	/** Set by the folder split once it has read the editors and the default (#1176). */
	editor?: {
		current: EditorChoice | null;
		label: (e: EditorChoice) => string;
		/** Set while the editors or the default are unread: reading, or failed. */
		read?: "loading" | "failed";
	};
	openIn?: (e: EditorChoice) => void;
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

const openInLabel = (c: DetailsCtx, e: EditorChoice) => c.editor?.label(e) ?? e;

export const detailsOpenFolder = defineAction({
	id: "details.openFolder",
	label: (c) =>
		c.editor?.current
			? `Open in ${openInLabel(c, c.editor.current)}`
			: "Open folder",
	icon: FolderOpen,
	when: (f) => !!f.is?.folder,
	run: (c) => c.openFolder(),
});

export const detailsOpenTerminal = defineAction({
	id: "details.openTerminal",
	label: "Terminal",
	icon: TerminalSign,
	when: (f) => !!f.is?.terminal,
	run: (c) => c.openTerminal(),
});

/** One opener row: shown when the host has it, ticked when it is the default (#1176). */
const openIn = (e: EditorChoice) => {
	const has: DetailsState = e === "system" ? "folder" : `has.${e}`;
	return {
		label: (c: DetailsCtx) => openInLabel(c, e),
		icon: e === "system" ? FolderOpen : FileCodeCorner,
		when: (f: Facts<DetailsState>) => !!f.is?.folder && !!f.is?.[has],
		checked: (c: DetailsCtx) => c.editor?.current === e,
		run: (c: DetailsCtx) => c.openIn?.(e),
	};
};

export const detailsOpenInVscode = defineAction({
	id: "details.openIn.vscode",
	...openIn("vscode"),
});
export const detailsOpenInCursor = defineAction({
	id: "details.openIn.cursor",
	...openIn("cursor"),
});
export const detailsOpenInZed = defineAction({
	id: "details.openIn.zed",
	...openIn("zed"),
});
export const detailsOpenInJetbrains = defineAction({
	id: "details.openIn.jetbrains",
	...openIn("jetbrains"),
});
export const detailsOpenInSublime = defineAction({
	id: "details.openIn.sublime",
	...openIn("sublime"),
});
export const detailsOpenInSystem = defineAction({
	id: "details.openIn.system",
	...openIn("system"),
});

/** A non-owner's pick opens without saving; the menu says whose default it is (#1176). */
export const detailsOwnerDefault = defineAction({
	id: "details.ownerDefault",
	label: "Default set by the owner",
	icon: Lock,
	when: (f) => !!f.is?.folder && !!f.is?.notOwner,
	disabled: () => true,
	run: () => undefined,
});
