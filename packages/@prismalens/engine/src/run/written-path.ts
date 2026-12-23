// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Which file of a folder a path an agent wrote names, read as text alone: this module makes
 * no file call, so a path outside the folder is refused before anything looks it up.
 */
import path from "node:path";

/** The folder a written path is judged against. */
export interface WrittenIn {
	/** The folder as recorded. */
	root: string;
	/** The same folder's real path, when the caller has it: an agent may write either. */
	realRoot?: string;
	/** Where a relative path starts; `root` when left out. */
	cwd?: string;
	platform?: NodeJS.Platform;
}

/** False for control characters and, on Windows, drive-relative paths, alternate streams and names Windows trims. */
export function plainPathText(
	written: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
	if (/[\u0000-\u001f\u007f]/.test(written)) return false;
	if (platform !== "win32") return true;
	if (written.replace(/^[a-z]:(?=[\\/])/i, "").includes(":")) return false;
	return !written
		.split(/[\\/]/)
		.some((s) => /[. ]$/.test(s) && !/^\.\.?$/.test(s));
}

/**
 * `written` from the top of the folder, with forward slashes and `..` collapsed; "" for the
 * folder itself, null when it is outside or is not a plain path. Links are not followed:
 * a caller that opens the result still checks them.
 */
export function pathAsWritten(
	folder: WrittenIn,
	written: string,
): string | null {
	const platform = folder.platform ?? process.platform;
	if (written === "" || !plainPathText(written, platform)) return null;
	const p = platform === "win32" ? path.win32 : path.posix;
	const target = p.resolve(folder.root, folder.cwd ?? "", written);
	for (const root of [folder.root, folder.realRoot]) {
		if (root === undefined) continue;
		// path.win32.relative compares without case, and gives an absolute path across drives and shares.
		const rel = p.relative(root, target);
		if (rel === ".." || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel))
			continue;
		return rel.replaceAll(p.sep, "/");
	}
	return null;
}
