// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HistoryDeps,
	HistoryReader,
	HistoryRoots,
	HistoryRow,
} from "../history.js";
import { envOf, parseJson, str, underRoot } from "./common.js";

const NEWEST = 2000;
const FIRST_LINE = 1024 * 1024;
const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;

/**
 * Codex: rollouts under `sessions/` and `archived_sessions/`, walked newest first by name (date
 * folders, then a timestamped file name), the first 2,000 read to their first line only. Reading
 * as it walks keeps the newest when the reader's time runs out on a big history.
 */
export const roots: HistoryRoots = (deps) => [
	envOf(deps, "CODEX_HOME") ?? deps.join(deps.home, ".codex"),
];

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (r) => {
		const rows: HistoryRow[] = [];
		const left = { n: NEWEST };
		for (const top of ["sessions", "archived_sessions"])
			walk(deps, deps.join(r, top), rows, left, 0);
		return rows;
	});

function walk(
	deps: HistoryDeps,
	dir: string,
	rows: HistoryRow[],
	left: { n: number },
	depth: number,
): void {
	if (depth > 4) return;
	const names = (deps.fs.readdir(dir) ?? []).sort().reverse();
	for (const name of names) {
		if (left.n <= 0) return;
		const path = deps.join(dir, name);
		const stat = deps.fs.stat(path);
		if (!stat) continue;
		if (stat.isDirectory) walk(deps, path, rows, left, depth + 1);
		else if (stat.isFile && ROLLOUT.test(name)) {
			left.n--;
			const cwd = cwdOf(deps, path);
			if (cwd) rows.push({ path: cwd, lastUsed: stat.mtimeMs, sessions: 1 });
		}
	}
}

function cwdOf(deps: HistoryDeps, path: string): string | undefined {
	const line = path.endsWith(".zst")
		? deps.fs.firstLineZst(path, FIRST_LINE)
		: firstLine(deps.fs.readHead(path, FIRST_LINE));
	if (!line) return undefined;
	const value = parseJson(line) as
		| { type?: unknown; payload?: { cwd?: unknown } }
		| undefined;
	return value?.type === "session_meta" ? str(value.payload?.cwd) : undefined;
}

function firstLine(head: { text: string; truncated: boolean }): string | null {
	const end = head.text.indexOf("\n");
	if (end >= 0) return head.text.slice(0, end);
	return head.truncated ? null : head.text;
}
