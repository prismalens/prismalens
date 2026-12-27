// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ReactNode, useState } from "react";
import { estimateLines } from "@/components/kit/Clamp";
import { cn } from "@/lib/utils";

/** Characters one line of an ask holds on a phone. */
const PER_LINE = 40;
const LINES = 3;
const WIDE_LINES = 6;

/**
 * What an ask is for: its first lines, and all of it one press away, scrolling in place so the
 * buttons under it stay in view. Nothing is ever left out.
 */
export function AskFold({
	text,
	wide,
	className,
	children,
}: {
	/** The text the children draw: its length decides whether it folds. */
	text: string;
	/** Characters one line holds on a wide screen. */
	wide: number;
	className?: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const everywhere = estimateLines(text, wide) > WIDE_LINES;
	if (!everywhere && estimateLines(text, PER_LINE) <= LINES)
		return <div className={cn("min-w-0", className)}>{children}</div>;
	return (
		<div
			className={cn("min-w-0", className)}
			data-clamp=""
			data-testid="ask-fold"
			data-open={open}
			data-folds={everywhere ? "all" : "phone"}
		>
			<div
				// Folded, a child's own bottom padding would show the top of one more line.
				className={cn(
					open
						? "max-md:max-h-[25dvh] max-md:overflow-y-auto"
						: "max-md:line-clamp-3 max-md:*:pb-0",
					everywhere &&
						(open
							? "md:max-h-[30dvh] md:overflow-y-auto"
							: "md:line-clamp-6 md:*:pb-0"),
				)}
			>
				{children}
			</div>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((o) => !o)}
				className={cn(
					"min-h-11 rounded-control text-meta text-text-2 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent md:min-h-7",
					!everywhere && "md:hidden",
				)}
			>
				{open ? "Hide" : "Show all"}
			</button>
		</div>
	);
}
