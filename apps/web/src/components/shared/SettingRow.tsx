// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { Help } from "@/components/kit/Help";
import { Surface } from "@/components/kit/Surface";
import { Button } from "@/components/ui/button";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { Hint } from "./Hint";
import { Row } from "./Row";

export interface SettingRowProps {
	label: ReactNode;
	/** One line under the label: what the setting does or what it is set to. */
	description?: ReactNode;
	/** Show every line of a description that the row exists to show. */
	wholeDescription?: boolean;
	/** The control, right-aligned: a switch, a button, an input, a state word. */
	children?: ReactNode;
	/** Below the row, full width: an input that needs the room, an error. */
	below?: ReactNode;
	className?: string;
	/** Also the row's anchor, so Settings search can land on it. */
	testId?: string;
	/** The row's own link target, where `testId` repeats on the page. */
	anchor?: string;
	/** Set away from its default: the row offers Reset (#1101 cat 18). */
	changed?: boolean;
	onReset?: () => void;
	/** Read-only here: the reason, shown in place of Reset. */
	locked?: string;
	/** On a phone the control stays beside the label: for a small one, such as a switch, over a long description. */
	besideOnPhone?: boolean;
}

/**
 * One setting: a Row whose meta says what it does or what it is set to, the
 * control on the right; on a phone a wide control drops under the label unless `besideOnPhone`.
 */
export function SettingRow({
	label,
	description,
	wholeDescription,
	children,
	below,
	className,
	testId,
	anchor: ownAnchor,
	changed,
	onReset,
	locked,
	besideOnPhone = false,
}: SettingRowProps) {
	const reset = changed && onReset && !locked && (
		<Button
			variant="ghost"
			size="sm"
			onClick={onReset}
			data-testid={testId ? `${testId}-reset` : undefined}
		>
			Reset
		</Button>
	);
	// A sentence about the setting is opt-in: the label's hint, or one ? on a phone,
	// which has no hover; a live state stays on the row (sheet §0.3).
	const phone = useMediaQuery(PHONE);
	const explains = typeof description === "string";
	const shown = explains ? undefined : description;
	const canReset = !!(changed && onReset && !locked);
	const anchor =
		ownAnchor ??
		testId ??
		(typeof label === "string"
			? `setting-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
			: undefined);
	const row = (
		<Row
			label={
				explains && phone ? (
					<span className="inline-flex min-w-0 items-center gap-1">
						<span className="min-w-0 truncate">{label}</span>
						<Help
							about={typeof label === "string" ? label : "This setting"}
							text={description}
						/>
					</span>
				) : explains ? (
					<Hint label={description}>
						<span
							// biome-ignore lint/a11y/noNoninteractiveTabindex: the label is focusable only to show its hint.
							tabIndex={0}
							aria-description={description}
							className="block w-fit max-w-full cursor-help truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
							data-testid="setting-about"
						>
							{label}
						</span>
					</Hint>
				) : (
					label
				)
			}
			meta={
				locked ? (
					<>
						{shown}
						{shown && " "}
						<span className="text-text-3" data-testid="host-only">
							{locked}
						</span>
					</>
				) : (
					shown
				)
			}
			trailing={
				reset ? (
					<>
						{reset}
						{children}
					</>
				) : (
					children
				)
			}
			below={below}
			stackOnPhone={!besideOnPhone}
			topOnPhone={besideOnPhone && !!(shown || locked)}
			wholeMeta={wholeDescription}
			className={className}
			testId={testId}
			anchor={anchor}
		/>
	);
	if (!anchor && !canReset) return row;
	return (
		<Surface
			id="settings.row"
			ctx={{
				link: anchor ? linkTo(anchor) : "",
				reset: () => onReset?.(),
				facts: { is: { changed: canReset, linkable: !!anchor } },
			}}
		>
			{row}
		</Surface>
	);
}

/** The page's own address with the row's anchor, which Settings scrolls to. */
const linkTo = (anchor: string) =>
	typeof window === "undefined"
		? `#${anchor}`
		: `${window.location.origin}${window.location.pathname}${window.location.search}#${anchor}`;

/** Every section's title line: the title leads its rows, and the hairline is where they start. */
const TITLE_LINE =
	"relative mb-1 pb-1.5 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-hairline";

/** The title of a section that is not a group of settings, such as a project's threads. */
export const SectionTitle = ({ children }: { children: ReactNode }) => (
	<h2 className={cn(TITLE_LINE, "pt-1 text-title text-text-1")}>{children}</h2>
);

/** A `SettingRow` inside a panel stands off its edge. */
export const PANEL_ROW = "px-3.5 after:inset-x-3";
/** The first of a component's rows that follow others in the panel: its line stays. */
export const PANEL_ROW_ON = "px-3.5 after:inset-x-3 first:after:block";

/** A titled group of setting rows; a count and one quiet action beside the title. */
export function SettingGroup({
	title,
	count,
	actions,
	description,
	children,
	className,
	testId,
	panel,
}: {
	/** Its rows stand inside one thin edge under a quiet title: a part of a page about one thing. */
	panel?: boolean;
	title: string;
	count?: number;
	actions?: ReactNode;
	description?: ReactNode;
	children: ReactNode;
	className?: string;
	testId?: string;
}) {
	return (
		<section
			id={testId}
			className={cn("mt-8 scroll-mt-24 first:mt-0", className)}
			data-testid={testId}
		>
			<div className={panel ? "mb-1.5 px-1" : TITLE_LINE}>
				<div className="flex min-h-7 items-center justify-between gap-3">
					<h3
						className={cn(
							"flex items-baseline gap-2",
							panel
								? "text-body font-medium text-text-2"
								: "text-title text-text-1",
						)}
					>
						{title}
						{count !== undefined && (
							<span className="text-body font-normal text-text-3 tabular-nums">
								{count}
							</span>
						)}
					</h3>
					{actions}
				</div>
				{description && (
					<p className="mt-0.5 text-meta text-text-3">{description}</p>
				)}
			</div>
			<div
				className={
					panel
						? "outlined overflow-clip rounded-dialog bg-surface-2"
						: undefined
				}
			>
				{children}
			</div>
		</section>
	);
}
