// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cn } from "@/lib/utils";

/**
 * One line that keeps the end when the start is shared. Short names ellipsise
 * as a whole; a long name keeps its last letters so near-identical titles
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
	if (name.length <= tail + 8) {
		return (
			<span className={cn("min-w-0 flex-1 truncate", className)}>{name}</span>
		);
	}
	return (
		<span className={cn("flex min-w-0 flex-1", className)}>
			<span className="min-w-0 truncate">{name.slice(0, -tail)}</span>
			<span className="shrink-0">{name.slice(-tail)}</span>
		</span>
	);
}
