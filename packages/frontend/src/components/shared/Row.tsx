// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

/**
 * A row of a settings pool (#673 w4): `[lead] [label / meta]
 * [trailing]`, at least 64 px, label 13/600, meta 12 px in two lines at most
 * inside 36rem, the control right and centred; a hairline between rows.
 */
export function Row({
	lead,
	label,
	meta,
	trailing,
	below,
	stackOnPhone = false,
	topOnPhone = false,
	wholeMeta = false,
	className,
	testId,
	anchor,
	...surface
}: {
	lead?: ReactNode;
	label: ReactNode;
	/** One line, ellipsised: what it is set to or what it does. */
	meta?: ReactNode;
	trailing?: ReactNode;
	/** Full width under the row: an input that needs the room, an error. */
	below?: ReactNode;
	/** On a phone the trailing control drops under the label. */
	stackOnPhone?: boolean;
	/** On a phone the trailing control sits beside the label, not centred on a tall row. */
	topOnPhone?: boolean;
	/** Show every line of `meta`: for text the row exists to show, such as a search result's sentence. */
	wholeMeta?: boolean;
	className?: string;
	testId?: string;
	/** An id a link can land on (Settings search); the row flashes when it is the target. */
	anchor?: string;
	/** A registered surface's props (`kit/Surface`) land on the row itself. */
	ref?: Ref<HTMLDivElement>;
} & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children" | "id">) {
	return (
		<div
			{...surface}
			id={anchor}
			className={cn(
				"flex min-h-16 min-w-0 flex-col justify-center border-t border-hairline py-3 first:border-t-0",
				anchor &&
					"scroll-mt-24 data-landed:-mx-4 data-landed:rounded-control data-landed:bg-surface-3 data-landed:px-4",
				className,
			)}
			data-testid={testId}
		>
			<div
				className={cn(
					"flex min-w-0 items-center gap-4",
					stackOnPhone && "max-sm:flex-col max-sm:items-stretch max-sm:gap-2",
					topOnPhone && "max-sm:items-start",
				)}
			>
				{lead && (
					<span className="inline-flex w-5 shrink-0 justify-center">
						{lead}
					</span>
				)}
				<div className="min-w-0 max-w-[36rem] flex-1">
					<div className="text-heading text-text-1">{label}</div>
					{meta && (
						<div
							className={cn(
								"mt-0.5 text-meta text-text-2",
								!wholeMeta && "line-clamp-2",
							)}
						>
							{meta}
						</div>
					)}
				</div>
				{trailing && (
					<div
						className={cn(
							"flex min-w-0 flex-wrap items-center gap-2 sm:ml-auto sm:shrink-0 sm:flex-nowrap sm:justify-end",
							// Half of what a 44 px target stands taller than the label's line.
							topOnPhone && "max-sm:-mt-3.5",
						)}
					>
						{trailing}
					</div>
				)}
			</div>
			{below && <div className="mt-2">{below}</div>}
		</div>
	);
}

/** A settings pool: one step above the canvas, radius 10, rows inside 16 px. */
export function Pool({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
	return <div data-pool="" className={cn("pool px-4", className)} {...props} />;
}
