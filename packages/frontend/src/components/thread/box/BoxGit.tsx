// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { prHostTerms } from "@prismalens/contracts";
import { ChevronDown } from "lucide-react";
import { Menu, type MenuEntry } from "@/components/kit/Menu";
import { entryOf, surfaceEntries } from "@/components/kit/registry";
import { Hint } from "@/components/shared/Hint";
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
	],
	changes: ["commit"],
	pr: ["resolveConflicts", "fixChecks", "markReady", "createPr"],
};
/** The row's word where the action's own is longer than the row has room for. */
const SHORT: Partial<Record<GitAction, string>> = {
	fixChecks: "Fix",
	resolveConflicts: "Resolve",
	restoreBranch: "Restore",
	reread: "Re-read",
	branchAndPush: "Create branch",
};
/** The step a row waits for while there is nothing to do, and why. */
const IDLE: Record<GitRow, (c: DetailsCtx) => readonly [string, string]> = {
	branch: () => ["Push", "Nothing to push"],
	changes: () => ["Commit", "Nothing to commit"],
	pr: (c) => [
		`Create ${prHostTerms(c.host).short}`,
		"No commits to open one from",
	],
};
const RED: ReadonlySet<GitAction> = new Set(["fixChecks", "resolveConflicts"]);

/** The one Git step a row offers now; its word stays, dimmed, while there is none. */
export function GitStep({
	row,
	ctx,
	primary,
	idle = true,
}: {
	row: GitRow;
	ctx: DetailsCtx;
	/** The step that comes next for the whole thread: the only one in the accent colour. */
	primary: GitAction | null;
	/** Keep the row's word when there is no step. */
	idle?: boolean;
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
	if (!id || !entry) {
		if (!idle || ctx.git) return null;
		const [label, why] = IDLE[row](ctx);
		return <BoxAct label={label} hint={why} off />;
	}
	return (
		<BoxAct
			label={SHORT[id] ?? entry.label}
			hint={entry.disabled ? (entry.why ?? "Not now") : entry.label}
			off={!!entry.disabled}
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
	const none = !entries.some((e) => !("separator" in e));
	const button = (
		<button
			type="button"
			aria-label="More Git actions"
			aria-disabled={none || undefined}
			data-testid="details-more-git"
			className="flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset aria-disabled:opacity-50 aria-disabled:hover:bg-transparent data-[state=open]:bg-surface-3 touch:size-9"
		>
			<ChevronDown aria-hidden className="size-3.5" />
		</button>
	);
	if (none) return <Hint label="No Git actions here">{button}</Hint>;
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
					<span className="truncate">{current}</span>
					<ChevronDown aria-hidden className="size-3 shrink-0" />
				</button>
			}
		/>
	);
}
