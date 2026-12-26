// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronDown } from "lucide-react";
import { Menu, type MenuEntry } from "@/components/kit/Menu";
import { entryOf, surfaceEntries } from "@/components/kit/registry";
import { Text } from "@/components/kit/Text";
import type { DetailsCtx } from "../panel/details.actions";
import type { GitAction } from "../panel/git-action";
import { BoxAct } from "./BoxRow";

type GitRow = "branch" | "changes" | "pr";

/** Which steps each row can carry, the most pressing first: a step stands where its fact is. */
const STEPS: Record<GitRow, readonly GitAction[]> = {
	branch: [
		"restoreBranch",
		"compare",
		"reread",
		"branchAndPush",
		"publish",
		"push",
		// Pushed, with no pull request yet: the branch's next step.
		"createPr",
	],
	changes: ["commit"],
	pr: ["resolveConflicts", "fixChecks", "markReady"],
};
/** The row's word where the action's own is longer than the row has room for. */
const SHORT: Partial<Record<GitAction, string>> = {
	fixChecks: "Fix",
	resolveConflicts: "Resolve",
	restoreBranch: "Restore",
	reread: "Re-read",
	branchAndPush: "Create branch",
};
const RED: ReadonlySet<GitAction> = new Set(["fixChecks", "resolveConflicts"]);

/** The one Git step a row offers now; none while a turn runs, when the menu says why. */
export function GitStep({
	row,
	ctx,
	primary,
}: {
	row: GitRow;
	ctx: DetailsCtx;
	/** The step that comes next for the whole thread: the only one in the accent colour. */
	primary: GitAction | null;
}) {
	// A worktree stuck in a Git state has its fix on the message box; the row doesn't say it twice.
	const id = ctx.git
		? row === "changes"
			? STEPS.changes.find((s) => ctx.facts.is?.[s])
			: undefined
		: (STEPS[row].find((s) => ctx.facts.is?.[s]) ??
			(row === "branch" && !ctx.branch && ctx.facts.is?.createBranch
				? "createBranch"
				: undefined));
	const entry = id ? entryOf(`details.${id}`, ctx) : null;
	if (!id || !entry || entry.disabled) return null;
	return (
		<BoxAct
			label={SHORT[id] ?? entry.label}
			hint={entry.label}
			tone={RED.has(id) ? "danger" : id === primary ? "accent" : "quiet"}
			onSelect={entry.onSelect}
			testId="details-git-action"
			action={id}
		/>
	);
}

const NOT_GIT = new Set(["openFolder", "openTerminal", "viewPr"]);

/** Every Git step open to the thread now, behind the Code label's chevron. */
export function MoreGit({ ctx }: { ctx: DetailsCtx }) {
	const entries = surfaceEntries("thread.details", "context", ctx).filter(
		(e: MenuEntry) => "separator" in e || !NOT_GIT.has(e.id),
	);
	if (!entries.some((e) => !("separator" in e))) return null;
	const button = (
		<button
			type="button"
			aria-label="More Git actions"
			data-testid="details-more-git"
			className="flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=open]:bg-surface-3 touch:size-9"
		>
			<ChevronDown aria-hidden className="size-3.5" />
		</button>
	);
	return (
		<Menu
			label="More Git actions"
			align="end"
			entries={entries}
			trigger={button}
		/>
	);
}

/** Which of the thread's repositories the Git rows are about. */
export function RepoPick({
	repos,
	current,
	onPick,
}: {
	repos: readonly string[];
	current: string | undefined;
	onPick: (name: string) => void;
}) {
	return (
		<Menu
			label="Git repository"
			align="end"
			entries={repos.map((name) => ({
				id: `repo-${name}`,
				label: name,
				checked: name === current,
				onSelect: () => onPick(name),
			}))}
			trigger={
				<button
					type="button"
					aria-label={`Git repository: ${current ?? "none"}`}
					data-testid="details-repo"
					className="flex h-6 min-w-0 items-center gap-1 rounded-control px-1.5 text-meta text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=open]:bg-surface-3 touch:h-9"
				>
					<Text overflow="truncate">{current ?? ""}</Text>
					<ChevronDown aria-hidden className="size-3 shrink-0" />
				</button>
			}
		/>
	);
}
