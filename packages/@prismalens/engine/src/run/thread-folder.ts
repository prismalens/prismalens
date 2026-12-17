// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lstatSync, readFileSync, realpathSync } from "node:fs";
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
	let text: string;
	try {
		text = readFileSync(join(dir, "package.json"), "utf8");
	} catch (e) {
		return codeOf(e) === "ENOENT" ? null : [];
	}
	try {
		return Object.keys(JSON.parse(text)?.scripts ?? {});
	} catch {
		return [];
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
