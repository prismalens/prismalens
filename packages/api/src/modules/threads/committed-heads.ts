// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { RunWorkspaceSchema } from "@prismalens/contracts";
import { gitEnv } from "../../core/harness/git-env.js";
import { outsideRepository, spawnGit } from "../../core/harness/git-spawn.js";

/** The commit each of a thread's repositories is at now, by its source; uncommitted work is never in it. */
export async function committedHeads(
	workspace: string | null,
): Promise<Map<string, string> | undefined> {
	const ws = workspace
		? RunWorkspaceSchema.safeParse(JSON.parse(workspace))
		: null;
	if (!ws?.success) return undefined;
	const heads = new Map<string, string>();
	for (const repo of ws.data.repos) {
		let head = repo.head;
		// A folder's worktree shares its objects, so a commit the starter made is reachable.
		if (repo.sourceKind === "folder")
			head =
				(
					await spawnGit(["-C", repo.dir, "rev-parse", "HEAD"], {
						...outsideRepository(
							gitEnv({ source: "machine", coreSshCommand: null }),
						),
						timeoutMs: 5_000,
					}).catch(() => ({ stdout: head }))
				).stdout.trim() || head;
		heads.set(repo.url, head);
	}
	return heads;
}
