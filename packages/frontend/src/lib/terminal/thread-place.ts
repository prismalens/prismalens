// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { useTerminalPlace } from "./store";

/** What a thread's record says about the folder its agent works in. */
export interface PlacedThread {
	repositoryId?: string | null;
	workspace?:
		| (Pick<RunWorkspace, "layout" | "cwd"> & {
				repos: readonly Pick<RunWorkspace["repos"][number], "sourceKind">[];
		  })
		| null;
}

/**
 * The terminal follows a thread to the folder its agent works in. A new thread's page shows
 * before its worktree exists; a thread that works in the project's own checkout shares its shells.
 */
export function useThreadTerminalPlace(
	id: string,
	thread: PlacedThread | null,
	run: { loading: boolean; live: boolean },
): void {
	const workspace = thread?.workspace;
	const project =
		workspace &&
		(workspace.layout === "folder" || workspace.layout === "in_place") &&
		workspace.repos.length <= 1 &&
		workspace.repos.every((r) => r.sourceKind === "folder")
			? thread.repositoryId
			: null;
	useTerminalPlace(
		project
			? { thread: id, project }
			: {
					thread: id,
					folder: workspace?.cwd,
					soon: run.loading || (run.live && !workspace),
				},
	);
}
