// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase, WorkIn } from "@prismalens/contracts";
import { Folder, FolderGit, FolderGit2 } from "lucide-react";
import { Picker, type PickerOption } from "@/components/kit/Picker";

/** Where one new thread works: a new worktree, the person's checkout, or a worktree that exists. */
export type WorkspacePick = { workIn: WorkIn } | { worktree: string };

const NEW = "new";
const CHECKOUT = "checkout";
const EXISTING = "worktree:";

const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);
const tailOf = (p: string[], k: number) => p.slice(-k).join("/");

/** Each path's shortest tail that no other path shares, so two `latest` folders read apart. */
export function shortPaths(paths: string[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const path of paths) {
		const mine = parts(path);
		let n = 1;
		while (
			n < mine.length &&
			paths.some((o) => o !== path && tailOf(parts(o), n) === tailOf(mine, n))
		)
			n++;
		out.set(path, tailOf(mine, n) || path);
	}
	return out;
}

/**
 * Each worktree's row name: its branch, which Git checks out in one worktree only, else its short
 * path; a name two rows would share falls back to the short path, with the branch after it.
 */
export function worktreeNames(
	trees: readonly { path: string; branch: string | null }[],
): Map<string, string> {
	const short = shortPaths(trees.map((w) => w.path));
	const first = trees.map((w) => w.branch ?? short.get(w.path) ?? w.path);
	return new Map(
		trees.map((w, i) => {
			const shared = first.filter((n) => n === first[i]).length > 1;
			const path = short.get(w.path) ?? w.path;
			return [
				w.path,
				!shared ? first[i] : w.branch ? `${path} · ${w.branch}` : path,
			];
		}),
	);
}

/** The pick a thread starts with: the project's remembered choice, else Settings, else a new worktree. */
export function defaultWorkspace(
	base: RunBase | undefined,
	fromSettings: WorkIn | undefined,
): WorkspacePick {
	return { workIn: base?.workIn ?? fromSettings ?? "worktree" };
}

/** The fields `POST /threads` takes for a pick. */
export const workspaceFields = (pick: WorkspacePick) =>
	"worktree" in pick ? { worktree: pick.worktree } : { workIn: pick.workIn };

/**
 * The composer's workspace chip, only on a local git project (its run base lists worktrees);
 * Settings → Runs holds the default it starts on.
 */
export function WorkspacePicker({
	base,
	value,
	onChange,
	disabled,
}: {
	base: RunBase;
	value: WorkspacePick;
	onChange: (pick: WorkspacePick) => void;
	disabled?: boolean;
}) {
	// A pick the list can't show right now (an unread list) stays on the chip.
	const trees = [
		...(base.worktrees ?? []),
		...("worktree" in value &&
		!(base.worktrees ?? []).some((w) => w.path === value.worktree)
			? [{ path: value.worktree, branch: null }]
			: []),
	];
	const names = worktreeNames(trees);
	const options: PickerOption[] = [
		{
			id: NEW,
			name: "New worktree",
			icon: FolderGit2,
			description: base.branch
				? `A worktree of ${base.branch}, apart from your files`
				: "A worktree apart from your files",
			testId: "workspace-new",
		},
		{
			id: CHECKOUT,
			name: "My checkout",
			icon: Folder,
			description: "Works in your own folder; you see each change as it lands",
			testId: "workspace-checkout",
		},
		...trees.map((w) => ({
			id: `${EXISTING}${w.path}`,
			name: names.get(w.path) ?? w.path,
			icon: FolderGit,
			description: w.branch ? `${w.path} on ${w.branch}` : w.path,
			// Only New worktree and My checkout are remembered for the project's next thread.
			group: "Existing worktrees, this time only",
			keywords: [w.path, ...(w.branch ? [w.branch] : [])],
			testId: "workspace-existing",
		})),
	];
	const current =
		"worktree" in value
			? `${EXISTING}${value.worktree}`
			: value.workIn === "checkout"
				? CHECKOUT
				: NEW;
	return (
		<Picker
			label="Workspace"
			side="bottom"
			options={options}
			value={current}
			disabled={disabled}
			onChange={(id) =>
				onChange(
					id.startsWith(EXISTING)
						? { worktree: id.slice(EXISTING.length) }
						: { workIn: id === CHECKOUT ? "checkout" : "worktree" },
				)
			}
			testId="composer-workspace"
		/>
	);
}
