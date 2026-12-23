// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { join } from "node:path";
import type { ThreadFolder } from "./auto-review.js";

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

function scripts(dir: string): string[] | null {
	let fd: number;
	try {
		// Opening a pipe would wait for a writer; Windows has no such flag and no such file.
		fd = openSync(
			join(dir, "package.json"),
			constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
		);
	} catch (e) {
		return codeOf(e) === "ENOENT" ? null : [];
	}
	try {
		if (!fstatSync(fd).isFile()) return [];
		return Object.keys(JSON.parse(readFileSync(fd, "utf8"))?.scripts ?? {});
	} catch {
		return [];
	} finally {
		closeSync(fd);
	}
}

/** The thread's folder on this machine's disk, for Auto's rules. */
export const threadFolder = (
	root: string,
	cwd: string = root,
): ThreadFolder => ({
	roots: [root],
	cwd,
	platform: process.platform,
	real,
	scripts,
});

/** What a session may change: relative paths resolve from the cwd the agent was actually given. */
export const sessionFolder = (
	run: {
		cwd: string;
		roots?: { cwd?: string; additional?: readonly string[] };
		attachmentsDir?: string;
	},
	takesDirectories: boolean,
): ThreadFolder => ({
	...threadFolder(run.cwd, (takesDirectories && run.roots?.cwd) || run.cwd),
	roots: [
		run.cwd,
		...(run.roots?.cwd ? [run.roots.cwd] : []),
		...(run.roots?.additional ?? []),
		...(run.attachmentsDir ? [run.attachmentsDir] : []),
	],
});
