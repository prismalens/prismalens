// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThreadFolder } from "./thread-actions.js";

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

function real(p: string): string | null {
	try {
		return realpathSync.native(p);
	} catch (e) {
		if (codeOf(e) !== "ENOENT") return null;
	}
	// A link to nothing fails as a missing file does, but a write through it lands at its target.
	try {
		lstatSync(p);
		return null;
	} catch (e) {
		return codeOf(e) === "ENOENT" ? p : null;
	}
}

/** Git reads a folder's own `.git`, whatever it is, before its parent's: one that can't be read is none. */
function repoOf(dir: string): string | null {
	for (let at = dir; ; at = dirname(at)) {
		try {
			lstatSync(join(at, ".git"));
			return at;
		} catch (e) {
			if (codeOf(e) !== "ENOENT" || dirname(at) === at) return null;
		}
	}
}

/** The thread's folder on this machine's disk. `repos`: more folders in repositories of its own. */
export const threadFolder = (
	root: string,
	cwd: string = root,
	repos: readonly string[] = [],
): ThreadFolder => ({
	roots: [root],
	cwd,
	platform: process.platform,
	real,
	repos: [root, cwd, ...repos],
	repoOf,
});

/** The folders of a thread's repositories when it has several. */
export const ownRepos = (roots?: {
	cwd?: string;
	additional?: readonly string[];
}): string[] => [
	...(roots?.cwd ? [roots.cwd] : []),
	...(roots?.additional ?? []),
];

/** What a session may change: relative paths resolve from the cwd the agent was actually given. */
export const sessionFolder = (
	run: {
		cwd: string;
		roots?: { cwd?: string; additional?: readonly string[] };
		attachmentsDir?: string;
	},
	takesDirectories: boolean,
): ThreadFolder => ({
	...threadFolder(
		run.cwd,
		(takesDirectories && run.roots?.cwd) || run.cwd,
		ownRepos(run.roots),
	),
	roots: [
		run.cwd,
		...(run.roots?.cwd ? [run.roots.cwd] : []),
		...(run.roots?.additional ?? []),
		...(run.attachmentsDir ? [run.attachmentsDir] : []),
	],
});
