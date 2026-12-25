// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

/**
 * A row of a list (design/GUIDELINES.md): `[lead] [label / meta] [trailing]`, 50 px, the
 * meta in two lines at most, the control right and centred; a hairline between rows.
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
	near = false,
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
	/** On a phone a trailing control too wide for the label's line drops under it. */
	stackOnPhone?: boolean;
	/** On a phone the trailing control sits beside the label, not centred on a tall row. */
	topOnPhone?: boolean;
	/** Show every line of `meta`: for text the row exists to show, such as a search result's sentence. */
	wholeMeta?: boolean;
	/** The control starts a column beside the label, not at the far edge, and `meta` runs under both. */
	near?: boolean;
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
				"relative flex min-h-[50px] min-w-0 flex-col justify-center py-[7px] after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-hairline first:after:hidden",
				anchor && "scroll-mt-24 data-landed:bg-surface-2",
				className,
			)}
			data-testid={testId}
		>
			<div
				className={cn(
					"flex min-w-0 items-center gap-4",
					stackOnPhone && "max-sm:flex-wrap max-sm:gap-y-1",
					topOnPhone && "max-sm:items-start",
					near && "sm:grid sm:grid-cols-[45%_minmax(0,1fr)] sm:gap-y-0.5",
				)}
			>
				{lead && !near && (
					<span className="inline-flex w-5 shrink-0 justify-center">
						{lead}
					</span>
				)}
				<div
					className={cn(
						"min-w-0 max-w-[36rem] flex-1",
						stackOnPhone && "max-sm:basis-40",
						near && "sm:contents",
					)}
				>
					<div data-row-label="" className="text-body text-text-1">
						{near && lead ? (
							<span className="flex items-center gap-4">
								<span className="inline-flex w-5 shrink-0 justify-center">
									{lead}
								</span>
								{label}
							</span>
						) : (
							label
						)}
					</div>
					{meta && (
						<div
							className={cn(
								"text-meta text-text-3 wrap-anywhere",
								!wholeMeta && "line-clamp-2",
								near && "sm:col-span-2 sm:row-start-2",
							)}
						>
							{meta}
						</div>
					)}
				</div>
				{trailing && (
					<div
						className={cn(
							"flex min-w-0 max-w-full flex-wrap items-center gap-2",
							near
								? "max-sm:ml-auto max-sm:justify-end sm:col-start-2 sm:row-start-1 max-sm:has-[[role=combobox]:last-child]:-mr-2 sm:has-[:is([role=combobox],[data-slot=picker],[data-variant=text],[data-variant=danger],[data-variant=ghost]):first-child]:-ml-2 sm:has-[[role=switch]:first-child]:-ml-0.5 sm:[&_[role=combobox]]:justify-start"
								: "ml-auto justify-end sm:shrink-0 sm:flex-nowrap has-[[role=combobox]:last-child]:-mr-2",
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

/** A list of rows on the page itself; no box. */
export function Pool({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
	return <div className={className} {...props} />;
}
