// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { type FactId, fact } from "@/components/kit/fact";
import { focusable } from "@/components/kit/Menu";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const TINT = { danger: "text-danger", warn: "text-warn" } as const;
/** One alarm, one wash: red failed, amber needs attention. */
const WASH = { danger: "bg-danger/10", warn: "bg-warn/10" } as const;
export type BoxTone = keyof typeof TINT;

const LINE =
	"flex h-7 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-body touch:h-11";
const PRESS =
	"outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";

/** One line of the box: a mark, what it is, its value at the right, then its one action. */
export function BoxRow({
	id,
	icon: Icon,
	mark,
	label,
	value,
	act,
	hint,
	meta,
	tone,
	wash = false,
	quiet = false,
	open,
	onOpen,
	link,
	factId,
	children,
}: {
	id: string;
	icon?: LucideIcon;
	/** A state's own mark in place of `icon`. */
	mark?: ReactNode;
	label: ReactNode;
	value?: ReactNode;
	act?: ReactNode;
	/** The whole line in words, for what the width cuts. */
	hint?: string;
	meta?: string;
	/** Tints the mark; `wash` also tints the row. */
	tone?: BoxTone | undefined;
	wash?: boolean;
	/** The stand-in of an absent fact ("No branch"), drawn dim. */
	quiet?: boolean;
	/** Set on a row that unfolds `children` under it. */
	open?: boolean;
	onOpen?: (() => void) | undefined;
	link?: LinkProps;
	factId?: FactId;
	children?: ReactNode;
}) {
	const body = (
		<>
			<span
				className={cn(GLYPH_COL, tone ? TINT[tone] : "text-text-3")}
				aria-hidden={mark ? undefined : true}
			>
				{mark ?? (Icon && <Icon className={GLYPH} />)}
			</span>
			<span
				className={cn(
					"flex min-w-0 flex-1 items-center gap-1",
					quiet ? "text-text-3" : "text-text-1 calmer:text-text-2",
				)}
			>
				{typeof label === "string" ? (
					<span className="truncate">{label}</span>
				) : (
					label
				)}
			</span>
			{value !== undefined && (
				<span className="flex shrink-0 items-center text-meta text-text-3 tabular-nums">
					{value}
				</span>
			)}
			{open !== undefined && (
				<ChevronRight
					aria-hidden
					className={cn(
						GLYPH,
						"text-text-3 transition-transform motion-reduce:transition-none",
						open && "rotate-90",
					)}
				/>
			)}
		</>
	);
	const data = {
		"data-testid": `details-${id}`,
		"data-quiet": quiet || undefined,
		"data-tone": tone,
		...fact(factId),
	};
	const line = link ? (
		<Link {...link} className={cn(LINE, PRESS)} {...data}>
			{body}
		</Link>
	) : onOpen ? (
		<button
			type="button"
			className={cn(LINE, PRESS)}
			aria-expanded={open}
			onClick={onOpen}
			{...data}
		>
			{body}
		</button>
	) : (
		<div
			// Its hint may be the only place a cut name shows whole, so the keyboard reaches it.
			ref={hint ? focusable : undefined}
			className={cn(LINE, hint && [PRESS, "hover:bg-transparent"])}
			{...data}
		>
			{body}
		</div>
	);
	return (
		<div className="flex min-w-0 flex-col">
			<div
				className={cn(
					"flex min-w-0 items-center rounded-control",
					wash && tone && WASH[tone],
				)}
			>
				<div className="min-w-0 flex-1">
					{hint ? (
						<Hint label={hint} meta={meta} side="left">
							{line}
						</Hint>
					) : (
						line
					)}
				</div>
				{act}
			</div>
			{open && children}
		</div>
	);
}

const ACT =
	"flex h-6 shrink-0 items-center rounded-control px-2 font-medium text-meta outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset aria-disabled:cursor-default aria-disabled:text-text-3 aria-disabled:opacity-60 aria-disabled:hover:bg-transparent touch:h-9";
const ACT_TONE = {
	accent: "text-accent",
	danger: "text-danger",
	quiet: "text-text-2 hover:text-text-1",
} as const;

/** A row's one action, as plain coloured words. Off, it keeps its place and its hint says why. */
export function BoxAct({
	label,
	hint,
	tone = "accent",
	off = false,
	onSelect,
	testId,
	action,
}: {
	label: string;
	/** What pressing it does, or why it can't now. */
	hint: string;
	tone?: keyof typeof ACT_TONE;
	off?: boolean;
	onSelect?: () => void;
	testId?: string;
	/** The registered action it runs, when it has one. */
	action?: string;
}) {
	return (
		<Hint label={hint} side="left">
			<button
				type="button"
				aria-disabled={off || undefined}
				aria-label={hint.startsWith(label) ? hint : `${label}: ${hint}`}
				onClick={off ? undefined : onSelect}
				className={cn(ACT, ACT_TONE[tone])}
				data-testid={testId}
				data-action={action}
			>
				{label}
			</button>
		</Hint>
	);
}

/** A fact still loading: its place is held, and it never says "No" before it knows. */
export function BoxWait({
	icon: Icon,
	id,
}: {
	icon: LucideIcon;
	/** The row it holds a place for, when an address can land there. */
	id?: string;
}) {
	return (
		<div className={LINE} aria-busy data-wait={id}>
			<span className={cn(GLYPH_COL, "text-text-3")} aria-hidden>
				<Icon className={GLYPH} />
			</span>
			<Skeleton className="h-2.5 w-24" />
		</div>
	);
}

/** A row whose own read failed; pressing it reads again. */
export function BoxUnread({
	id,
	icon,
	what,
	onRetry,
}: {
	id: string;
	icon: LucideIcon;
	what: string;
	onRetry: () => void;
}) {
	return (
		<BoxRow
			id={id}
			icon={icon}
			label={`${what} didn't load`}
			act={
				<BoxAct
					label="Retry"
					hint={`Retry: read ${what.toLowerCase()} again`}
					onSelect={onRetry}
				/>
			}
		/>
	);
}
