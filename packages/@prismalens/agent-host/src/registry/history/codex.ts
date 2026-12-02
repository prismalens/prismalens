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
 * Codex: every rollout under `sessions/` and `archived_sessions/`, the 2,000 newest by mtime
 * (a resumed thread keeps its creation-date folder), each read to its first line only.
 */
export const roots: HistoryRoots = (deps) => [
	envOf(deps, "CODEX_HOME") ?? deps.join(deps.home, ".codex"),
];

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (r) => {
		const files: { path: string; mtimeMs: number }[] = [];
		for (const top of ["sessions", "archived_sessions"])
			collect(deps, deps.join(r, top), files, 0);
		files.sort((a, b) => b.mtimeMs - a.mtimeMs);
		const rows: HistoryRow[] = [];
		for (const f of files.slice(0, NEWEST)) {
			const cwd = cwdOf(deps, f.path);
			if (cwd) rows.push({ path: cwd, lastUsed: f.mtimeMs, sessions: 1 });
		}
		return rows;
	});

function collect(
	deps: HistoryDeps,
	dir: string,
	out: { path: string; mtimeMs: number }[],
	depth: number,
): void {
	if (depth > 4) return;
	for (const name of deps.fs.readdir(dir) ?? []) {
		const path = deps.join(dir, name);
		const stat = deps.fs.stat(path);
		if (!stat) continue;
		if (stat.isDirectory) collect(deps, path, out, depth + 1);
		else if (stat.isFile && ROLLOUT.test(name))
			out.push({ path, mtimeMs: stat.mtimeMs });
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
