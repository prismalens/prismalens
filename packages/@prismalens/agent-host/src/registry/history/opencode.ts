// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HistoryDeps,
	HistoryReader,
	HistoryRoots,
	HistoryRow,
} from "../history.js";
import {
	envOf,
	epochMs,
	isAbsolutePath,
	parseJson,
	readable,
	resultOf,
	str,
	underRoot,
} from "./common.js";

/** OpenCode: `session.directory` per directory from every channel's db, else its JSON session files. */
export const roots: HistoryRoots = (deps) => [
	deps.join(
		envOf(deps, "XDG_DATA_HOME") ?? deps.join(deps.home, ".local", "share"),
		"opencode",
	),
];

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (dir) => {
		const dbs = databases(deps, dir);
		const skipped: string[] = [];
		const rows = dbs.length
			? dbs.flatMap((db) => readable(skipped, () => fromDb(deps, db)) ?? [])
			: fromStorage(deps, deps.join(dir, "storage", "session"), skipped);
		return resultOf(rows, skipped);
	});

/** upstream `packages/cli/src/database-path.ts`: `$OPENCODE_DB`, else each channel's db. */
function databases(deps: HistoryDeps, dir: string): string[] {
	const set = envOf(deps, "OPENCODE_DB");
	if (set) {
		const path = isAbsolutePath(set) ? set : deps.join(dir, set);
		return deps.fs.stat(path)?.isFile ? [path] : [];
	}
	return (deps.fs.readdir(dir) ?? [])
		.filter((n) => n === "opencode.db" || /^opencode-[^.]+\.db$/.test(n))
		.map((n) => deps.join(dir, n));
}

function fromDb(deps: HistoryDeps, db: string): HistoryRow[] {
	return deps.sqlite
		.query(
			db,
			"SELECT directory, MAX(time_updated) AS t, COUNT(*) AS n FROM session WHERE time_archived IS NULL GROUP BY directory",
		)
		.flatMap((r) => {
			const path = str(r.directory);
			return path
				? [{ path, lastUsed: epochMs(r.t), sessions: Number(r.n) || 1 }]
				: [];
		});
}

function fromStorage(
	deps: HistoryDeps,
	sessions: string,
	skipped: string[],
): HistoryRow[] {
	const rows: HistoryRow[] = [];
	for (const project of deps.fs.readdir(sessions) ?? []) {
		const dir = deps.join(sessions, project);
		for (const name of deps.fs.readdir(dir) ?? []) {
			if (!name.endsWith(".json")) continue;
			const head = readable(skipped, () =>
				deps.fs.readHead(deps.join(dir, name), 64 * 1024),
			);
			const value = parseJson(head?.text ?? "") as
				| {
						directory?: unknown;
						time?: { updated?: unknown; archived?: unknown };
				  }
				| undefined;
			const path = str(value?.directory);
			if (path && value?.time?.archived == null)
				rows.push({
					path,
					lastUsed: epochMs(value?.time?.updated),
					sessions: 1,
				});
		}
	}
	return rows;
}
