// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ReactNode, useState } from "react";
import { estimateLines } from "@/components/kit/Clamp";
import { cn } from "@/lib/utils";

/** Characters one line of an ask holds on a phone. */
const PER_LINE = 40;
const LINES = 3;

/**
 * What an ask is for, folded on a phone so the buttons under it stay in view. The whole text is
 * one press away and then scrolls in place; a wide screen draws it as its caller does.
 */
export function AskFold({
	text,
	className,
	children,
}: {
	/** The text the children draw: its length decides whether it folds. */
	text: string;
	className?: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	if (estimateLines(text, PER_LINE) <= LINES)
		return <div className={cn("min-w-0", className)}>{children}</div>;
	return (
		<div
			className={cn("min-w-0", className)}
			data-clamp=""
			data-testid="ask-fold"
			data-open={open}
		>
			<div
				className={
					open
						? "max-md:max-h-[25dvh] max-md:overflow-y-auto"
						: // A child's own bottom padding would show the top of a fourth line.
							"max-md:line-clamp-3 max-md:*:pb-0"
				}
			>
				{children}
			</div>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((o) => !o)}
				className="min-h-11 text-meta text-text-2 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent md:hidden"
			>
				{open ? "Show less" : "Show all"}
			</button>
		</div>
	);
}
