// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useRef } from "react";
import { Hint } from "@/components/shared/Hint";
import { cn } from "@/lib/utils";

/**
 * Text that says what it does when it doesn't fit. `truncate` cuts to one line and shows
 * the whole text in a Hint while cut; a touch screen has no hover, so there it wraps.
 * `wrap` breaks long words. Several lines with Show more is the kit's Clamp.
 */
export function Text({
	children,
	overflow,
	className,
	testId,
	id,
	told,
}: {
	children: string;
	overflow: "truncate" | "wrap";
	/** The control around it shows the whole text in its own hint, so this opens none. */
	told?: boolean;
	className?: string;
	testId?: string;
	/** For a control that names itself by this text (aria-labelledby). */
	id?: string;
}) {
	const el = useRef<HTMLSpanElement>(null);
	if (overflow === "wrap")
		return (
			<span
				className={cn("min-w-0 break-words", className)}
				data-behaviour="text-fit"
				data-testid={testId}
				id={id}
			>
				{children}
			</span>
		);
	return (
		<Hint
			label={children}
			when={!told}
			skip={() =>
				!el.current || el.current.scrollWidth <= el.current.clientWidth
			}
		>
			<span
				ref={el}
				className={cn(
					"min-w-0 truncate pointer-coarse:whitespace-normal pointer-coarse:break-words",
					className,
				)}
				data-behaviour="text-fit"
				data-full-text=""
				data-testid={testId}
				id={id}
			>
				{children}
			</span>
		</Hint>
	);
}
