// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import {
	type RunWorkspaceRepo,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import { gitEnv } from "../../core/harness/git-env.js";
import { outsideRepository, spawnGit } from "../../core/harness/git-spawn.js";

const at = {
	...outsideRepository(gitEnv({ source: "machine", coreSshCommand: null })),
	timeoutMs: 5_000,
};

/** A commit made in a clone is only there: copies its objects to the source, which gets no new ref. */
async function shareCommit(
	repo: RunWorkspaceRepo,
	head: string,
): Promise<void> {
	const has = await spawnGit(
		["-C", repo.url, "cat-file", "-e", `${head}^{commit}`],
		at,
	).then(
		() => true,
		() => false,
	);
	if (has) return;
	await spawnGit(
		[
			...["-C", repo.url, "-c", "maintenance.auto=false", "-c", "gc.auto=0"],
			...["fetch", "--quiet", "--no-tags", "--no-write-fetch-head"],
			...["--no-recurse-submodules", repo.dir, "HEAD"],
		],
		{ ...at, timeoutMs: 60_000 },
	).catch(() => {
		throw new ORPCError("CONFLICT", {
			message: `The latest commit of ${repo.name} could not be copied out of its clone. Try again, or push it first.`,
		});
	});
}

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
		if (repo.sourceKind === "folder") {
			head =
				(
					await spawnGit(["-C", repo.dir, "rev-parse", "HEAD"], at).catch(
						() => ({ stdout: head }),
					)
				).stdout.trim() || head;
			if (head !== repo.head) await shareCommit(repo, head);
		}
		heads.set(repo.url, head);
	}
	return heads;
}
