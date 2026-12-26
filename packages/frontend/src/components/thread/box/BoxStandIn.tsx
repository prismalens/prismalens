// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FolderGit2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { boxBlocks, boxItems } from "@/registry/closed/box-item";
import { BoxWait } from "./BoxRow";
import { useBoxPrefs } from "./box-prefs";

/**
 * The box until its first reads are in: the first section's label and one line. It promises no
 * more, since a row that turns out to have nothing to say would take its place away again.
 */
export function BoxStandIn({ className }: { className?: string }) {
	const { order, shows } = useBoxPrefs();
	const first = order.find((b) =>
		boxItems.members.some((i) => boxItems.get(i).block === b && shows(i)),
	);
	if (!first) return null;
	return (
		<section
			aria-label="Details"
			aria-busy
			data-testid="details-card"
			className={cn("flex flex-col overflow-hidden", className)}
		>
			<div className="flex flex-col px-1.5 pt-1 pb-1.5">
				<div className="flex h-7 items-center pl-2 font-medium text-meta text-text-3 touch:h-10">
					{boxBlocks.get(first).label}
				</div>
				<BoxWait icon={FolderGit2} />
			</div>
		</section>
	);
}
