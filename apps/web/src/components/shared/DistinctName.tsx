// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cn } from "@/lib/utils";

/**
 * One line that keeps the end when the start is shared. Short names ellipsise
 * as a whole; a long name keeps its last words so near-identical titles
 * stay distinct. The full name is still the text.
 */
export function DistinctName({
	name,
	className,
	tail = 10,
}: {
	name: string;
	className?: string;
	tail?: number;
}) {
	// Code points, so the cut never splits a surrogate pair; `whitespace-pre` keeps a
	// space at the cut, so whitespace collapses first. `max-w-full` keeps the tail
	// inside a box narrower than it.
	const chars = Array.from(name.replace(/\s+/g, " "));
	if (chars.length <= tail + 8) {
		return (
			<span className={cn("min-w-0 flex-1 truncate", className)}>{name}</span>
		);
	}
	const split = chars.length - tail;
	const space = chars.lastIndexOf(" ", split);
	const cut = space >= 8 && split - space <= tail ? space : split;
	return (
		<span className={cn("flex min-w-0 flex-1", className)}>
			<span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">
				{chars.slice(0, cut).join("")}
			</span>
			<span className="max-w-full shrink-0 overflow-hidden text-ellipsis whitespace-pre">
				{chars.slice(cut).join("")}
			</span>
		</span>
	);
}
