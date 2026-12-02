// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HistoryReader, HistoryRoots, HistoryRow } from "../history.js";
import {
	envOf,
	epochMs,
	fileUriToPath,
	parseJson,
	underRoot,
} from "./common.js";

/** Antigravity: each conversation's `workspace_uris`, a JSON array of `file:` folder URIs. */
export const roots: HistoryRoots = (deps) => {
	const base = envOf(deps, "GEMINI_HOME") ?? deps.join(deps.home, ".gemini");
	return [deps.join(base, "antigravity"), deps.join(base, "antigravity-cli")];
};

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (root) => {
		const db = deps.join(root, "conversation_summaries.db");
		if (!deps.fs.stat(db)?.isFile) return [];
		return deps.sqlite
			.query(
				db,
				"SELECT workspace_uris, last_modified_time FROM conversation_summaries",
			)
			.flatMap((r): HistoryRow[] => {
				const uris =
					typeof r.workspace_uris === "string"
						? parseJson(r.workspace_uris)
						: null;
				if (!Array.isArray(uris)) return [];
				const lastUsed = epochMs(r.last_modified_time);
				return uris.flatMap((u) => {
					const path = typeof u === "string" ? fileUriToPath(u) : null;
					return path ? [{ path, lastUsed, sessions: 1 }] : [];
				});
			});
	});
