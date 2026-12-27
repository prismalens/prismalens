// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowseFoldersResult, FolderEntry } from "@prismalens/contracts";

/** The server's own test is `classifySource`; this only picks what the dialog shows. */
const URL_LIKE = /^(https?:\/\/|ssh:\/\/|git:\/\/|[\w.-]+@[\w.-]+:)/;

/** The project page's Settings section, where a "Project settings" link lands. */
export const PROJECT_SETTINGS_ANCHOR = "project-settings";

export const isGitUrl = (s: string) => URL_LIKE.test(s.trim());

/** A typed path as the folder to list and the start of the name being typed in it. */
export function splitTyped(typed: string): {
	dir: string | null;
	prefix: string;
} {
	const t = typed.trim();
	if (!t) return { dir: null, prefix: "" };
	const cut = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
	if (cut < 0) return { dir: t, prefix: "" };
	return { dir: t.slice(0, cut + 1), prefix: t.slice(cut + 1) };
}

/** The entries to show: hidden ones only when asked, and those starting with what was typed. */
export function shownEntries(
	entries: FolderEntry[],
	prefix: string,
	hidden: boolean,
): FolderEntry[] {
	const p = prefix.toLowerCase();
	return entries.filter(
		(e) =>
			(hidden || !e.hidden || p.startsWith(".")) &&
			e.name.toLowerCase().startsWith(p),
	);
}

export const BROWSE_ERROR: Record<
	Extract<BrowseFoldersResult, { ok: false }>["error"],
	string
> = {
	denied: "No access here",
	missing: "No such folder",
	timeout: "Took too long",
	"not-folder": "Not a folder",
	"not-absolute": "Type a full path",
	link: "Goes through a link",
	busy: "Folder reads busy",
};

/** A trailing separator is for listing; the source saved is the folder itself. */
export function sourceOf(typed: string): string {
	const t = typed.trim();
	return /^[A-Za-z]:[\\/]$|^\/$/.test(t) ? t : t.replace(/[\\/]+$/, "");
}
