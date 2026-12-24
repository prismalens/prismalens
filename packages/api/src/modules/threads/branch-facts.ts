// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskActionChanges } from "@prismalens/contracts";
import { askChanges } from "../asks/ask-changes.js";
import { numstat } from "../investigations/worktree-changes.js";
import { localGit } from "./git-local.js";

/**
 * What `commit` adds to `base`, from this checkout's copy of the remote's branch. A base it has
 * no copy of, or git failing, gives nothing: a wrong count is worse than none on a card.
 */
export async function branchFacts(
	cwd: string,
	commit: string,
	base: string,
): Promise<{ commits?: number; changes?: AskActionChanges }> {
	try {
		const from = (
			await localGit(cwd, [
				"rev-parse",
				"--verify",
				"--quiet",
				`refs/remotes/origin/${base}^{commit}`,
			])
		).trim();
		if (!/^[0-9a-f]{40,64}$/.test(from)) return {};
		const [count, stat] = await Promise.all([
			localGit(cwd, ["rev-list", "--count", `${from}..${commit}`]),
			localGit(cwd, [
				"diff",
				"--numstat",
				"-z",
				"--no-renames",
				"--no-ext-diff",
				"--no-textconv",
				`${from}...${commit}`,
			]),
		]);
		const files = [...numstat(stat)].map(([path, [additions, deletions]]) => ({
			path,
			additions,
			deletions,
		}));
		return {
			commits: Number(count),
			changes: askChanges(files, { whole: true, counted: true }),
		};
	} catch {
		return {};
	}
}
