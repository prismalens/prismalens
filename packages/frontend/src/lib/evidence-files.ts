// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RunWorkspace, threadFileAt } from "@prismalens/contracts";
import type { RunStep } from "@/components/run/run-steps";

/** A file in one of the thread's folders, and the lines a citation points at. */
export interface FileAt {
	/** The root it is in, as `threadFolders` names it. */
	repo: string;
	path: string;
	line: number | null;
	/** The range's last line; equals `line` for a single line. */
	end: number | null;
}

const LINE = /(?::(\d+)(?:[-:](\d+))?|#L(\d+)(?:-L?(\d+))?)$/;

/** A path the agent read or cites, with its lines, in the thread's folders; null outside them all. */
export function locate(
	raw: string,
	ws: RunWorkspace | null | undefined,
	line: number | null = null,
): FileAt | null {
	if (!ws) return null;
	let text = raw.trim().replace(/^[`'"]|[`'"]$/g, "");
	let end = line;
	const m = LINE.exec(text);
	if (m) {
		line = Number(m[1] ?? m[3]);
		const last = Number(m[2] ?? m[4] ?? line);
		end = last >= line ? last : line;
		text = text.slice(0, m.index);
	}
	const at = threadFileAt(ws, text);
	return at && { repo: at.root, path: at.path, line, end };
}

/** The file a read step named, in the thread's folders; null for any other step. */
export function stepFile(
	s: RunStep,
	ws: RunWorkspace | null | undefined,
): FileAt | null {
	return s.kind === "file" && s.verb === "Read" && s.path
		? locate(s.path, ws, s.line ?? null)
		: null;
}

/** A size in the unit a person reads: `812 KB`, `2.3 MB`, `1.4 GB`. */
export function sizeWord(bytes: number): string {
	if (bytes >= 1024 ** 3)
		return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, "")} GB`;
	if (bytes >= 1024 * 1024)
		return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
