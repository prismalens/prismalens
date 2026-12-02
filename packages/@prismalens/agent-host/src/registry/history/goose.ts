// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HistoryDeps, HistoryReader } from "../history.js";
import { envOf, epochMs, isAbsolutePath, str, underRoot } from "./common.js";

/** Goose: `sessions.working_dir` in its sessions db, archived sessions skipped. */
export const read: HistoryReader = (deps) =>
	underRoot(deps, dataDirs(deps), (data) => {
		const db = deps.join(data, "sessions", "sessions.db");
		if (!deps.fs.stat(db)?.isFile) return [];
		return deps.sqlite
			.query(
				db,
				"SELECT working_dir, MAX(updated_at) AS t, COUNT(*) AS n FROM sessions WHERE archived_at IS NULL GROUP BY working_dir",
			)
			.flatMap((row) => {
				const path = str(row.working_dir);
				return path
					? [{ path, lastUsed: epochMs(row.t), sessions: Number(row.n) || 1 }]
					: [];
			});
	});

/** goose `config/paths.rs`: `$GOOSE_PATH_ROOT/data`, else etcetera's app data dir for Block/goose. */
function dataDirs(deps: HistoryDeps): string[] {
	const root = envOf(deps, "GOOSE_PATH_ROOT");
	if (root && isAbsolutePath(root)) return [deps.join(root, "data")];
	if (deps.platform === "win32") {
		const appData =
			envOf(deps, "APPDATA") ?? deps.join(deps.home, "AppData", "Roaming");
		return [deps.join(appData, "Block", "goose", "data")];
	}
	const xdg =
		envOf(deps, "XDG_DATA_HOME") ?? deps.join(deps.home, ".local", "share");
	const dirs = [deps.join(xdg, "goose")];
	if (deps.platform === "darwin")
		dirs.push(
			deps.join(
				deps.home,
				"Library",
				"Application Support",
				"Block",
				"goose",
				"data",
			),
		);
	return dirs;
}
