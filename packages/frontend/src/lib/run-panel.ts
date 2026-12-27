// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isSafeRepoPath,
	type RunWorkspace,
	threadFolders,
} from "@prismalens/contracts";
import type { FileAt } from "./evidence-files";

export {
	PANEL_TABS,
	type PanelTab,
	panelSearch,
	panelTab,
} from "./panel-search";

/** `repo:path#L41-L44`: the file in the URL. */
export function fileParam(f: FileAt): string {
	const range = f.line ? `#L${f.line}-L${f.end ?? f.line}` : "";
	return `${f.repo}:${f.path}${range}`;
}

export function fileFromParam(
	param: string,
	ws: RunWorkspace | null | undefined,
): FileAt | null {
	const m = /^([^:]+):([^#]+)(?:#L(\d+)(?:-L(\d+))?)?$/.exec(param);
	if (!m) return null;
	const [, name, path = "", a, b] = m;
	const at = ws && threadFolders(ws).find((f) => f.root === name);
	if (!at || !isSafeRepoPath(path)) return null;
	const line = a ? Number(a) : null;
	const end = line === null ? null : Math.max(line, b ? Number(b) : line);
	return { repo: at.root, path, line, end };
}

export interface PatchFile {
	path: string;
	oldPath: string | null;
	text: string;
}

/** A multi-file unified patch, one entry per `diff --git` header. */
export function splitPatch(patch: string): PatchFile[] {
	const starts = Array.from(patch.matchAll(/^diff --git /gm)).map(
		(m) => m.index ?? 0,
	);
	const out: PatchFile[] = [];
	starts.forEach((start, i) => {
		const text = patch.slice(start, starts[i + 1] ?? patch.length);
		const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(text);
		const from = /^rename from (.+)$/m.exec(text)?.[1];
		const to = /^rename to (.+)$/m.exec(text)?.[1];
		const path = to ?? header?.[2] ?? "";
		// Git splits a file that became a symlink (or back) into a deletion and a creation; one file in numstat (#975 OBJ-013).
		const prev = out[out.length - 1];
		if (prev && path && prev.path === path && !from) prev.text += text;
		else out.push({ path, oldPath: from ?? null, text });
	});
	return out;
}

/** A sentence for a file change with no lines to draw (a mode change, a binary file); null when it has hunks. */
export function changeNote(text: string): string | null {
	if (/^@@ /m.test(text)) return null;
	const from = /^old mode (\d+)$/m.exec(text)?.[1];
	const to = /^new mode (\d+)$/m.exec(text)?.[1];
	if (from && to) return `Mode changed from ${from} to ${to}.`;
	if (/^Binary files /m.test(text)) return "Binary file changed.";
	return "No line changes.";
}
