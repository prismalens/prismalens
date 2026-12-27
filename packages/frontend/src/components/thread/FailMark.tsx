// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { X } from "lucide-react";
import { Hint } from "@/components/shared/Hint";
import { cn } from "@/lib/utils";

/**
 * How many calls failed, as a mark; with `why` it says the last one's reason and opens the
 * line at it. Red until a later try of each passed: a finished retry asks for nothing.
 */
export function FailMark({
	n,
	fixed = 0,
	why,
	onOpen,
}: {
	n: number;
	/** How many of them a later try made good (`TurnDid.fixed`). */
	fixed?: number;
	why?: string | null;
	onOpen?: () => void;
}) {
	const settled = fixed >= n;
	const label = settled
		? `${n} failed, then passed`
		: fixed > 0
			? `${n} failed, ${fixed} then passed`
			: `${n} failed`;
	const look = cn(
		"flex shrink-0 items-center gap-0.5 text-meta tabular-nums",
		settled ? "text-text-3" : "text-danger",
	);
	const body = (
		<>
			<X aria-hidden className="size-3 stroke-[2]" />
			{n}
		</>
	);
	return (
		<Hint label={why && !settled ? `${label}: ${why}` : label}>
			{onOpen ? (
				<button
					type="button"
					onClick={onOpen}
					aria-label={
						why && !settled ? `${label}: ${why}. Show it` : `${label}. Show it`
					}
					className={cn(
						look,
						"h-7 min-w-6 justify-center rounded-control outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11 max-md:min-w-11",
					)}
					data-testid="tools-failed"
				>
					{body}
				</button>
			) : (
				<span
					role="img"
					aria-label={label}
					className={look}
					data-testid="tools-failed"
				>
					{body}
				</span>
			)}
		</Hint>
	);
}
