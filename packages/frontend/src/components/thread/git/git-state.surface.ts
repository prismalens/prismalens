// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

const STEPS = [
	"gitState.resolve",
	"gitState.openFiles",
	"gitState.compare",
	"gitState.reread",
	"gitState.restore",
	"gitState.settle",
] as const;

/** The git-state chip in the thread header: a click or right-click lists the state's next steps. */
export const gitStateChip = defineSurface({
	id: "git.state",
	object: "gitState",
	label: "Git state",
	menus: { context: [...STEPS], more: [...STEPS] },
	states: { default: "git-state-chip", phone: "git-state-chip" },
	marks: ["gitState"],
	data: [
		"threads.context",
		"threads.feed",
		"threads.gitAction",
		"src/lib/api/hooks/use-thread-context-orpc.ts#useThreadContext",
		"src/components/thread/git/use-git-action.ts#useGitAction",
	],
	words: {
		marks: ["gitState"],
		conditions: ["git.conflict", "git.force-push", "git.branch-deleted"],
	},
	why: {
		line: "A thread whose branch is in a conflict, was rewritten, deleted or moved says so in the header, and a click lists the next steps.",
		issue: 1101,
	},
});

/** The same steps on the composer's top edge, so the thread itself names the state and its next step. */
export const gitStateStrip = defineSurface({
	id: "git.strip",
	object: "gitState",
	label: "Git state strip",
	menus: { context: [...STEPS], more: [...STEPS] },
	states: { default: "git-state-strip", phone: "git-state-strip" },
	marks: ["gitState"],
	data: [
		"threads.context",
		"threads.feed",
		"threads.gitAction",
		"src/lib/api/hooks/use-thread-context-orpc.ts#useThreadContext",
		"src/components/thread/git/use-git-action.ts#useGitAction",
	],
	words: {
		marks: ["gitState"],
		conditions: ["git.conflict", "git.force-push", "git.branch-deleted"],
	},
	why: {
		line: "The composer's top edge repeats the git state in a sentence with its next steps, so the thread itself names what to do about the branch.",
		issue: 1101,
	},
	tests: ["src/components/thread/ThreadPage.composer.test.tsx"],
});
