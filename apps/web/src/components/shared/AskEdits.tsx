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
	return out.join("\n");
}

/** What an approval would change in each file, as added and removed lines. */
export default function AskEdits({ edits }: { edits: readonly AskEdit[] }) {
	return (
		<div className="flex min-w-0 flex-col gap-1.5" data-testid="ask-change">
			{edits.map((edit, i) => {
				const text = revealed(changedLines(edit));
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: one file can change in two places, and the list never reorders.
					<div key={i} className="min-w-0">
						{edits.length > 1 && (
							<p className="font-mono text-meta text-text-2 [overflow-wrap:anywhere]">
								{revealed(edit.path)}
							</p>
						)}
						{/* It scrolls in place, so the buttons under it stay in view. */}
						<section
							aria-label={`Change to ${edit.path}`}
							className="max-h-[25dvh] min-w-0 overflow-y-auto rounded-control bg-surface-3 py-1.5 pr-2.5 outline-none focus-visible:ring-2 focus-visible:ring-accent"
						>
							<ChangeLines text={text} path={edit.path} />
						</section>
					</div>
				);
			})}
		</div>
	);
}
