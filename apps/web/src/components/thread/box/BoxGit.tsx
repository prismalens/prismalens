// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import { ChevronDown } from "lucide-react";
import { Menu, type MenuEntry } from "@/components/kit/Menu";
import { Press } from "@/components/shared/Press";
import { entryOf, surfaceEntries } from "@/lib/actions/registry";
import { cn } from "@/lib/utils";
import type { GitAction } from "../panel/git-action";
import type { useDetailsCard } from "../panel/use-details-card";
import { SMALL } from "./BoxRow";

/** The button's word for a step that waits; a step without one is rare, so the menu holds it. */
const WORD: Partial<Record<GitAction, string>> = {
	commit: "Commit",
	push: "Push",
	createPr: "Create PR",
	markReady: "Mark ready",
	branchAndPush: "Create branch",
	fixChecks: "Fix checks",
	resolveConflicts: "Resolve",
	restoreBranch: "Restore",
	compare: "Compare",
};
const RED: ReadonlySet<GitAction> = new Set(["fixChecks", "resolveConflicts"]);
/** On the open button and the pull request themselves. */
const NOT_GIT = new Set(["openFolder", "openTerminal", "viewPr"]);

/**
 * The thread's one Git button: it names the step that comes next and opens every step, that one
 * first. While the agent works none can run, so it says Git and the menu says why.
 */
export function GitButton({
	card,
	live,
}: {
	card: ReturnType<typeof useDetailsCard>;
	live: boolean;
}) {
	const { ctx, primary, repos } = card;

	const next =
		primary && WORD[primary] && !live
			? entryOf(`details.${primary}`, ctx)
			: null;
	const word = next && !next.disabled && primary ? WORD[primary] : undefined;
	/** The surface's Git steps, the next one first. */
	const stepsOf = (all: readonly MenuEntry[]) => {
		const steps = all.filter((e) => !("separator" in e) && !NOT_GIT.has(e.id));
		return [
			...steps.filter((e) => e.id === primary),
			...steps.filter((e) => e.id !== primary),
		];
	};
	if (!stepsOf(surfaceEntries("thread.details", "context", ctx)).length)
		return null;
	const which: MenuEntry[] = [
		// The steps are about one repository, so a thread with several says which.
		...(repos.length > 1
			? [
					{ id: "sep-repo", separator: true } as const,
					...repos.map((name) => ({
						id: `repo-${name}`,
						label: name,
						checked: name === card.repo?.name,
						onSelect: () => card.selectRepo(name),
					})),
				]
			: []),
	];
	return (
		<Menu
			label="Git"
			align="end"
			entries={[
				...stepsOf(surfaceEntries("thread.details", "context", ctx)),
				...which,
			]}
			trigger={
				<Press
					aria-label={word ? `${word}, and more Git steps` : "Git steps"}
					data-testid="details-git"
					data-action={word && primary ? primary : undefined}
					data-part="git"
					data-is={word && primary ? "step" : "menu"}
					className={cn(
						SMALL,
						"gap-0.5 px-1.5 font-medium",
						word && primary
							? RED.has(primary)
								? "text-danger"
								: "text-accent"
							: "text-text-3 hover:text-text-1",
					)}
				>
					{word ?? "Git"}
					<ChevronDown aria-hidden className="size-3" />
				</Press>
			}
		/>
	);
}
