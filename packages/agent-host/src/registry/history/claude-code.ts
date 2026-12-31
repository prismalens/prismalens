// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HistoryDeps,
	HistoryReader,
	HistoryResult,
	HistoryRoots,
	HistoryRow,
} from "../history.js";
import { envOf, headLines, parseJson, str, underRoot } from "./common.js";

const HEAD = 64 * 1024;
const PER_BUCKET = 5;

/**
 * Claude Code: per bucket under `projects/`, newest bucket first, the 5 newest transcripts, each read to its first
 * line with a `cwd` within 64 KiB. A bucket's name is a lossy encoding and is never decoded.
 */
export const roots: HistoryRoots = (deps) => [
	envOf(deps, "CLAUDE_CONFIG_DIR") ?? deps.join(deps.home, ".claude"),
];

export const read: HistoryReader = (deps) =>
	underRoot(deps, roots(deps), (r) =>
		readProjects(deps, deps.join(r, "projects")),
	);

function readProjects(deps: HistoryDeps, projects: string): HistoryResult {
	const rows: HistoryRow[] = [];
	let odd = false;
	// Newest bucket first, so a reader cut short still has the projects in use now.
	const buckets = (deps.fs.readdir(projects) ?? [])
		.map((name) => {
			const dir = deps.join(projects, name);
			return { dir, mtimeMs: deps.fs.stat(dir)?.mtimeMs ?? 0 };
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	for (const { dir } of buckets) {
		const names = deps.fs.readdir(dir);
		if (!names) continue;
		const transcripts = names
			.filter((n) => n.endsWith(".jsonl"))
			.map((n) => {
				const path = deps.join(dir, n);
				return { path, stat: deps.fs.stat(path) };
			})
			.filter((t) => t.stat?.isFile)
			.sort((a, b) => (b.stat?.mtimeMs ?? 0) - (a.stat?.mtimeMs ?? 0))
			.slice(0, PER_BUCKET);
		for (const t of transcripts) {
			const got = cwdOf(deps, t.path);
			if (got === "odd") odd = true;
			else if (got)
				rows.push({
					path: got,
					lastUsed: t.stat?.mtimeMs ?? null,
					sessions: 1,
				});
		}
	}
	return {
		status: odd ? { state: "unknown-format" } : { state: "found" },
		rows,
	};
}

/** The first `cwd` in the transcript's head; "odd" when a whole line is not JSON. */
function cwdOf(deps: HistoryDeps, path: string): string | null | "odd" {
	for (const line of headLines(deps.fs.readHead(path, HEAD))) {
		const value = parseJson(line);
		if (value === undefined) return "odd";
		const cwd =
			value && typeof value === "object"
				? str((value as { cwd?: unknown }).cwd)
				: undefined;
		if (cwd) return cwd;
	}
	return null;
}
