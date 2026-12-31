// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema.
import { isSafeRepoPath } from "./evidence-blob-values.js";

/** The root of the thread's own folder, beside or instead of named repositories. */
export const OWN_FOLDER = ".";

interface Placed {
	layout: string;
	cwd: string;
	repos: readonly { name: string; dir: string }[];
}

/**
 * The folders a thread works in, as the Files tab shows them. Several worktrees sit in one folder
 * the agent starts in, so that folder's loose files are a root too; checkouts share none.
 */
export function threadFolders(ws: Placed): { root: string; dir: string }[] {
	const repos = ws.repos.map((r) => ({ root: r.name, dir: r.dir }));
	const own = { root: OWN_FOLDER, dir: ws.cwd };
	if (!repos.length) return [own];
	return ws.layout === "multi" ? [...repos, own] : repos;
}

const slashes = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
/** Windows spells one folder in either case. */
const spelled = (s: string) => (/^[A-Za-z]:/.test(s) ? s.toLowerCase() : s);

/**
 * A path an agent wrote, as a file of one of the thread's folders: absolute, from the folder the
 * agent starts in, or `repo/…`, how a page shows a single copy. Null outside them all.
 */
export function threadFileAt(
	ws: Placed,
	raw: string,
): { root: string; path: string } | null {
	const said = slashes(raw);
	const whole = said.startsWith("/") || /^[A-Za-z]:\//.test(said);
	const rel = (
		ws.layout === "single" ? said.replace(/^repo\//, "") : said
	).replace(/^(?:\.\/)+/, "");
	const full = whole ? said : `${slashes(ws.cwd)}/${rel}`;
	for (const { root, dir } of threadFolders(ws)) {
		const top = `${slashes(dir)}/`;
		if (!spelled(full).startsWith(spelled(top))) continue;
		const path = full.slice(top.length);
		return isSafeRepoPath(path) ? { root, path } : null;
	}
	return null;
}
