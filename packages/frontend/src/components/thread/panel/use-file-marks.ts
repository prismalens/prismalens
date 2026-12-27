// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitStatusEntry } from "@pierre/trees";
import type { RunWorkspace } from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { orpc } from "@/lib/api/orpc-client";
import { useScopedChanges } from "../diff/use-scoped-changes";
import { rowOf } from "./folder-tree-paths";

/**
 * The files the agent changed, as marks on the tree's rows: from the thread's diff where a folder
 * has git history, else from the agent's own edits.
 */
export function useFileMarks(
	threadId: string,
	workspace: RunWorkspace,
	roots: readonly string[],
	live: boolean,
): GitStatusEntry[] {
	const hasGit = workspace.repos.length > 0;
	const changes = useScopedChanges(
		hasGit ? threadId : "",
		"all",
		undefined,
		live,
	);
	const compared = new Set(
		changes.data?.repos.flatMap((r) => (r.state === "ok" ? [r.repo] : [])),
	);
	const loose = roots.some((r) => !compared.has(r));
	const edited = useQuery({
		...orpc.threadFiles.edited.queryOptions({ input: { id: threadId } }),
		refetchInterval: live ? 5000 : false,
		retry: false,
		enabled: loose && !(hasGit && changes.isPending),
	});
	return useMemo(() => {
		const marks = new Map<string, GitStatusEntry["status"]>();
		const diffed = new Set<string>();
		for (const r of changes.data?.repos ?? []) {
			if (r.state !== "ok") continue;
			diffed.add(r.repo);
			const outside = new Set(r.scoped?.outside);
			for (const f of r.files)
				if (f.status !== "deleted" && !outside.has(f.path))
					marks.set(
						rowOf(roots, { root: r.repo, path: f.path }),
						f.status === "added" ? "added" : "modified",
					);
		}
		for (const f of edited.data?.files ?? [])
			if (!diffed.has(f.root)) marks.set(rowOf(roots, f), f.how);
		return [...marks].map(([path, status]) => ({ path, status }));
	}, [changes.data, edited.data, roots]);
}
