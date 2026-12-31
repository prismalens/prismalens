// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * A row, chip or mark that is pressed and draws its own look: the button's behaviour and focus
 * ring, nothing else. A control that reads as a button is `Button`.
 */
export function Press({ className, ...props }: React.ComponentProps<"button">) {
	return (
		<button
			type="button"
			data-slot="press"
			className={cn(
				"outline-none focus-visible:ring-2 focus-visible:ring-accent",
				className,
			)}
			{...props}
		/>
	);
}
