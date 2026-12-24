// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ASK_ACTION_FILES_MAX,
	type AskActionChanges,
} from "@prismalens/contracts";

/**
 * Changed files as a card carries them: the first ones, and totals over all of them.
 * `whole`: `files` is every changed file. `counted`: a file with no counts is binary, not unread.
 */
export function askChanges(
	files: readonly {
		path: string;
		additions: number | null;
		deletions: number | null;
	}[],
	{ whole, counted }: { whole: boolean; counted: boolean },
): AskActionChanges {
	const sum = (k: "additions" | "deletions") =>
		files.reduce((n, f) => n + (f[k] ?? 0), 0);
	return {
		...(whole ? { total: files.length } : {}),
		...(whole && counted
			? { additions: sum("additions"), deletions: sum("deletions") }
			: {}),
		files: files
			.slice(0, ASK_ACTION_FILES_MAX)
			.map(({ path, additions, deletions }) => ({
				path: path.slice(0, 1000),
				...(additions === null ? {} : { additions }),
				...(deletions === null ? {} : { deletions }),
			})),
	};
}
