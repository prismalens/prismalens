// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronRight, type LucideIcon } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { type FactId, fact } from "./fact";

/** One fact of a card: a mark, its words, its value at the right. */
export interface DetailsRow {
	id: string;
	/** The fact the row shows, from `registry/closed/fact.ts`. */
	fact?: FactId;
	/** Rows of one group sit together; a hairline separates groups. */
	group: string;
	icon?: LucideIcon;
	/** A brand or agent mark in place of `icon`. */
	mark?: ReactNode;
	/** Tints the icon only (sheet §9.1); the words stay neutral. */
	tone?: "danger" | "warn" | "accent" | "ok" | "sev-high" | "sev-low";
	label: ReactNode;
	value?: ReactNode;
	/** Two lines for prose such as a likely cause; everything else is one. */
	lines?: 1 | 2;
	mono?: boolean;
	quiet?: boolean;
	onOpen?: () => void;
	/** A row drawn by its caller, such as a line of buttons. */
	control?: ReactNode;
	/** Puts the row inside its object's registered surface, so right-click offers that object's menu. */
	wrap?: (row: ReactElement) => ReactElement;
}

const TONE = {
	danger: "text-danger",
	warn: "text-warn",
	accent: "text-accent",
	"sev-high": "text-sev-high",
	"sev-low": "text-sev-low",
	ok: "text-ok",
} as const;

function Row({ row }: { row: DetailsRow }) {
	const el = RowBody({ row });
	return row.wrap ? row.wrap(el) : el;
}

function RowBody({ row }: { row: DetailsRow }) {
	if (row.control)
		return (
			<div
				className="flex min-w-0 flex-col"
				data-testid={`details-${row.id}`}
				{...fact(row.fact)}
			>
				{row.control}
			</div>
		);
	const body = (
		<>
			<span
				className={cn(
					"flex h-5 w-3.5 shrink-0 items-center justify-center",
					row.tone ? TONE[row.tone] : "text-text-3",
				)}
			>
				{row.mark ??
					(row.icon && (
						<row.icon aria-hidden className="size-3.5 stroke-[1.75]" />
					))}
			</span>
			<span
				className={cn(
					"min-w-0 flex-1 text-text-1",
					row.lines === 2 ? "line-clamp-2" : "truncate",
					row.mono && "font-mono text-mono leading-5",
					row.quiet && "text-text-3",
				)}
			>
				{row.label}
			</span>
			{row.value !== undefined && (
				<span className="shrink-0 text-body">{row.value}</span>
			)}
			{row.onOpen && (
				<ChevronRight
					aria-hidden
					className="size-3.5 shrink-0 self-center text-text-3"
				/>
			)}
		</>
	);
	const cls = cn(
		"flex w-full min-w-0 gap-2 rounded-control px-2 text-left text-body",
		row.lines === 2 ? "min-h-11 items-start py-1" : "h-7 items-center",
	);
	return row.onOpen ? (
		<button
			type="button"
			className={cn(
				cls,
				"outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent",
			)}
			onClick={row.onOpen}
			data-testid={`details-${row.id}`}
			{...fact(row.fact)}
		>
			{body}
		</button>
	) : (
		<div
			className={cls}
			data-testid={`details-${row.id}`}
			data-quiet={row.quiet || undefined}
			{...fact(row.fact)}
		>
			{body}
		</div>
	);
}

/** The rows, grouped, with a hairline between groups. */
export function DetailsCard({
	rows,
	className,
}: {
	rows: DetailsRow[];
	className?: string;
}) {
	const groups = [...new Set(rows.map((r) => r.group))];
	return (
		<section
			aria-label="Details"
			className={cn("flex flex-col rounded-pool bg-surface-1 p-1.5", className)}
			data-testid="fact-card"
		>
			{groups.map((g, i) => (
				<Fragment key={g}>
					{i > 0 && <div className="mx-2 my-1 h-px bg-hairline" />}
					{rows
						.filter((r) => r.group === g)
						.map((r) => (
							<Row key={r.id} row={r} />
						))}
				</Fragment>
			))}
		</section>
	);
}
