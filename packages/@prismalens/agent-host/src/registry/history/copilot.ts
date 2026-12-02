// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HistoryReader, HistoryRoots } from "../history.js";
import { envOf, epochMs, str, underRoot } from "./common.js";

/** GitHub Copilot CLI: `sessions.cwd` in its session store. */
export const roots: HistoryRoots = (deps) => [
	envOf(deps, "COPILOT_HOME") ?? deps.join(deps.home, ".copilot"),
];

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (r) => {
		const db = deps.join(r, "session-store.db");
		if (!deps.fs.stat(db)?.isFile) return [];
		return deps.sqlite
			.query(
				db,
				"SELECT cwd, MAX(updated_at) AS t, COUNT(*) AS n FROM sessions GROUP BY cwd",
			)
			.flatMap((row) => {
				const path = str(row.cwd);
				return path
					? [{ path, lastUsed: epochMs(row.t), sessions: Number(row.n) || 1 }]
					: [];
			});
	});
