// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskEdit } from "@prismalens/wire";
import { ChangeLines } from "@/components/kit/ChangeLines";
import { revealed } from "@/lib/ask-lines";
import { changeText } from "@/lib/turn-summary";

/** Unchanged lines kept on each side of a change. */
const AROUND = 3;

/** A change's lines, with each long unchanged stretch counted in place of shown. */
export function changedLines(edit: AskEdit): string {
	const lines = changeText({ old: edit.old ?? "", new: edit.new }).split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; ) {
		let end = i;
		while (end < lines.length && lines[end]?.startsWith(" ")) end++;
		const before = i === 0 ? 0 : AROUND;
		const after = end === lines.length ? 0 : AROUND;
		const left = end - i - before - after;
		if (left > 1)
			out.push(
				...lines.slice(i, i + before),
				` ${left} unchanged lines`,
				...lines.slice(end - after, end),
			);
		else out.push(...lines.slice(i, end));
		i = end;
		if (i < lines.length) out.push(lines[i++] ?? "");
	}
	return [...out, ...lastBreak(edit)].join("\n");
}

/** A line break added or removed at the very end, which no line of the change shows. */
function lastBreak({ old, new: now }: AskEdit): string[] {
	if (!old || !now || old.endsWith("\n") === now.endsWith("\n")) return [];
	return [`${old.endsWith("\n") ? "-" : "+"}[line break at the end]`];
}

/** What an approval would change in each file, as added and removed lines. */
export default function AskEdits({ edits }: { edits: readonly AskEdit[] }) {
	return (
		// One scroll for all the files, so the buttons under it stay in view.
		<section
			aria-label={`Change to ${[...new Set(edits.map((e) => e.path))].join(", ")}`}
			className="flex max-h-[25dvh] min-w-0 flex-col gap-1.5 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-accent"
			data-testid="ask-change"
		>
			{edits.map((edit, i) => {
				// One file can change in two places, and the list never reorders.
				const nth = edits.slice(0, i).filter((e) => e.path === edit.path);
				return (
					<div key={`${nth.length}:${edit.path}`} className="min-w-0">
						{edits.length > 1 && (
							<p className="font-mono text-meta text-text-2 [overflow-wrap:anywhere]">
								{revealed(edit.path)}
							</p>
						)}
						<div className="min-w-0 rounded-control bg-surface-3 py-1.5 pr-2.5">
							<ChangeLines
								text={revealed(changedLines(edit))}
								path={edit.path}
							/>
						</div>
					</div>
				);
			})}
		</section>
	);
}
