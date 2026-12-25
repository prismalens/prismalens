// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { boxBlocks, boxItems } from "@/registry/closed/box-item";
import { useBoxPrefs } from "./box-prefs";

/** Rows that wait for something to say keep no place of their own. */
const SOMETIMES = new Set(["commands", "plan"]);

/** The box's shape until its code arrives: the person's blocks and rows, so nothing moves then. */
export function BoxStandIn({ className }: { className?: string }) {
	const { order, shows } = useBoxPrefs();
	return (
		<section
			aria-label="Details"
			aria-busy
			data-testid="details-card"
			className={cn("flex flex-col overflow-hidden", className)}
		>
			{order.map((b) => {
				const rows = boxItems.members.filter(
					(i) => boxItems.get(i).block === b && shows(i) && !SOMETIMES.has(i),
				);
				return (
					rows.length > 0 && (
						<div key={b} className="flex flex-col px-1.5 pt-1 pb-1.5">
							<div className="flex h-7 items-center pl-2 font-medium text-meta text-text-3 touch:h-10">
								{boxBlocks.get(b).label}
							</div>
							{rows.map((i) => (
								<div key={i} className="flex h-7 items-center pl-2 touch:h-11">
									<Skeleton className="h-2.5 w-32" />
								</div>
							))}
						</div>
					)
				);
			})}
		</section>
	);
}
