// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as SwitchPrimitive from "@radix-ui/react-switch";
import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * An on/off setting: on fills the track with the accent; off is a thin outline and thumb in --control-edge.
 * The box is 24 px (44 px on a phone) with the 34x20 track painted in its content box,
 * so the target meets the size floor without a bigger track (#1101 bar 5.7).
 * Each radius is the padding on its axis plus the track's 10 px, or the phone's track turns oval.
 */
function Switch({
	className,
	...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
	return (
		<SwitchPrimitive.Root
			data-slot="switch"
			className={cn(
				"peer relative inline-flex h-6 w-[38px] shrink-0 items-center rounded-full bg-clip-content p-0.5 transition-colors duration-(--dur-fast) ease-(--ease-standard) disabled:cursor-not-allowed disabled:opacity-50 before:pointer-events-none before:absolute before:inset-0.5 before:rounded-full before:border before:border-control-edge data-[state=checked]:bg-accent-solid data-[state=checked]:before:border-transparent max-sm:before:inset-x-[5px] max-sm:before:inset-y-3 max-sm:h-11 max-sm:w-11 max-sm:rounded-[15px/22px] max-sm:bg-clip-content max-sm:px-[5px] max-sm:py-3",
				className,
			)}
			{...props}
		>
			<SwitchPrimitive.Thumb
				data-slot="switch-thumb"
				className="pointer-events-none block size-4 scale-75 rounded-full bg-control-edge transition-[translate,scale,background-color] duration-(--dur-fast) ease-(--ease-out) data-[state=checked]:translate-x-3.5 data-[state=checked]:scale-100 data-[state=checked]:bg-accent-fg mx-0.5"
			/>
		</SwitchPrimitive.Root>
	);
}

export { Switch };
