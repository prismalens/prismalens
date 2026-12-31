// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The thread page's right side: the box beside the transcript, its top right corner at one place
 * on every thread. Undocked it is the column alone, so the transcript never remounts (#1130).
 */
export function DetailsDock({
	docked,
	card,
	children,
	className,
}: {
	docked: boolean;
	card: ReactNode;
	/** The transcript column. */
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"relative flex h-full min-w-0",
				docked && ["gap-4", className],
			)}
			data-testid={docked ? "details-dock" : undefined}
			data-dock={docked ? "docked" : undefined}
		>
			<div className="min-w-0 flex-1">{children}</div>
			{docked && (
				<div className="relative flex w-(--box-w) shrink-0 flex-col pt-2 pb-4">
					{card}
				</div>
			)}
		</div>
	);
}
