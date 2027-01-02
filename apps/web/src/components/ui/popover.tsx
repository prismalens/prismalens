// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as PopoverPrimitive from "@radix-ui/react-popover";
import * as React from "react";

import { titleRowHeight } from "@/lib/desktop";
import { cn } from "@/lib/utils";

const Popover = PopoverPrimitive.Root;

const PopoverTrigger = PopoverPrimitive.Trigger;

const PopoverAnchor = PopoverPrimitive.Anchor;

const PopoverContent = React.forwardRef<
	React.ElementRef<typeof PopoverPrimitive.Content>,
	React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(({ className, align = "center", sideOffset = 4, ...props }, ref) => (
	<PopoverPrimitive.Portal>
		<PopoverPrimitive.Content
			ref={ref}
			align={align}
			sideOffset={sideOffset}
			collisionPadding={{ top: titleRowHeight() }}
			data-float="pop"
			className={cn(
				"floating z-50 w-72 rounded-pool p-3 text-text-1 outline-none",
				className,
			)}
			{...props}
		/>
	</PopoverPrimitive.Portal>
));
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

/** For a popover that draws its own panel. */
const PopoverPortal = PopoverPrimitive.Portal;
const PopoverRawContent = PopoverPrimitive.Content;

export {
	Popover,
	PopoverAnchor,
	PopoverContent,
	PopoverPortal,
	PopoverRawContent,
	PopoverTrigger,
};
