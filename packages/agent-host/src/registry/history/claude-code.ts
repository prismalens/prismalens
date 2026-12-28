// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HistoryDeps,
	HistoryReader,
	HistoryResult,
	HistoryRoots,
	HistoryRow,
} from "../history.js";
import {
	envOf,
	headLines,
	parseJson,
	readable,
	resultOf,
	str,
	underRoot,
} from "./common.js";

const HEAD = 64 * 1024;
const PER_BUCKET = 5;
/** Transcripts dated per bucket: a folder with thousands must not spend the time of all the others. */
const DATED = 200;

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

function readProjects(
	deps: HistoryDeps,
	projects: string,
): HistoryRow[] | HistoryResult {
	const rows: HistoryRow[] = [];
	const skipped: string[] = [];
	let odd = false;
	// Newest bucket first, so a reader cut short still has the projects in use now.
	const buckets = (deps.fs.readdir(projects) ?? [])
		.map((name) => {
			const dir = deps.join(projects, name);
			const stat = readable(skipped, () => deps.fs.stat(dir));
			return { dir, mtimeMs: stat?.mtimeMs ?? 0 };
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	for (const { dir, mtimeMs } of buckets) {
		const names = deps.fs.readdir(dir);
		if (!names) continue;
		// An `agent-` file is a subagent's, not a conversation of its own.
		const all = names.filter(
			(n) => n.endsWith(".jsonl") && !n.startsWith("agent-"),
		);
		const dated = all.slice(0, DATED);
		const transcripts = dated
			.map((n) => {
				const path = deps.join(dir, n);
				return { path, stat: readable(skipped, () => deps.fs.stat(path)) };
			})
			.filter((t) => t.stat?.isFile)
			.sort((a, b) => (b.stat?.mtimeMs ?? 0) - (a.stat?.mtimeMs ?? 0))
			.slice(0, PER_BUCKET);
		const read: HistoryRow[] = [];
		for (const t of transcripts) {
			const got = readable(skipped, () => cwdOf(deps, t.path));
			if (got === "odd") odd = true;
			else if (got)
				read.push({
					path: got,
					// Past the dated ones, the folder itself says when a conversation was last added.
					lastUsed:
						dated.length < all.length
							? Math.max(t.stat?.mtimeMs ?? 0, mtimeMs)
							: (t.stat?.mtimeMs ?? null),
					sessions: 1,
				});
		}
		// Those past the newest few are counted by name, unless the bucket holds two folders.
		const [first] = read;
		if (first && read.every((r) => r.path === first.path))
			first.sessions += all.length - transcripts.length;
		rows.push(...read);
	}
	return odd
		? { status: { state: "unknown-format" }, rows }
		: resultOf(rows, skipped);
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
