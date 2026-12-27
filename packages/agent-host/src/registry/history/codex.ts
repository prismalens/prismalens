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
	parseJson,
	readable,
	resultOf,
	str,
	underRoot,
} from "./common.js";

const NEWEST = 2000;
const FIRST_LINE = 1024 * 1024;
const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;

/**
 * Codex: rollouts under `sessions/` and `archived_sessions/`, ranked together by name (each
 * starts with its creation time) and read newest first, 2,000 of them, each to its first line.
 * Then an older rollout resumed since is read too, up to 200, so a big history read in part
 * still holds the projects in use now.
 */
export const roots: HistoryRoots = (deps) => [
	envOf(deps, "CODEX_HOME") ?? deps.join(deps.home, ".codex"),
];

const RESUMED = 200;

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (r) => {
		const files: { path: string; name: string }[] = [];
		for (const top of ["sessions", "archived_sessions"])
			list(deps, deps.join(r, top), files, 0);
		files.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
		const rows: HistoryRow[] = [];
		const skipped: string[] = [];
		const statOf = (path: string) =>
			readable(skipped, () => deps.fs.stat(path));
		let oldest = Number.POSITIVE_INFINITY;
		const readOne = (path: string, mtimeMs: number) => {
			const cwd = readable(skipped, () => cwdOf(deps, path));
			if (cwd) rows.push({ path: cwd, lastUsed: mtimeMs, sessions: 1 });
		};
		for (const f of files.slice(0, NEWEST)) {
			const stat = statOf(f.path);
			if (!stat?.isFile) continue;
			oldest = Math.min(oldest, stat.mtimeMs);
			readOne(f.path, stat.mtimeMs);
		}
		let resumed = 0;
		for (const f of files.slice(NEWEST)) {
			if (resumed >= RESUMED) break;
			const stat = statOf(f.path);
			if (!stat?.isFile || stat.mtimeMs <= oldest) continue;
			resumed++;
			readOne(f.path, stat.mtimeMs);
		}
		return resultOf(rows, skipped);
	});

/** Rollout files by name only: no stat, so ranking a big history stays cheap. */
function list(
	deps: HistoryDeps,
	dir: string,
	out: { path: string; name: string }[],
	depth: number,
): void {
	if (depth > 4) return;
	for (const name of deps.fs.readdir(dir) ?? []) {
		const path = deps.join(dir, name);
		if (ROLLOUT.test(name)) out.push({ path, name });
		else list(deps, path, out, depth + 1);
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
