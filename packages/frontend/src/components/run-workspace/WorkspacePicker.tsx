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

const tail = (path: string) =>
	path.split(/[\\/]/).filter(Boolean).pop() ?? path;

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
		...(base.worktrees ?? []).map((w) => ({
			id: `${EXISTING}${w.path}`,
			name: tail(w.path),
			icon: FolderGit,
			description: w.branch ? `${w.path} on ${w.branch}` : w.path,
			group: "Existing worktrees",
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
