// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** A choice's mark, the size of a row icon: a circle where one answer is taken, a box where several are. */
export const OptionMark = ({ on, many }: { on: boolean; many: boolean }) => (
	<span
		aria-hidden
		className={cn(
			"grid size-3.5 shrink-0 place-items-center border-[1.5px]",
			many ? "rounded-[3px]" : "rounded-full",
			on ? "border-accent!" : "border-text-2!",
			on && many && "bg-accent text-canvas",
		)}
	>
		{on &&
			(many ? (
				<Check className="size-2.5 stroke-[3.5]" />
			) : (
				<span className="size-1.5 rounded-full bg-accent" />
			))}
	</span>
);
