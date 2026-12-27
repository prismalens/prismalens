// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { type FactId, fact } from "@/components/kit/fact";
import { focusable } from "@/components/kit/Menu";
import { Text } from "@/components/kit/Text";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const TINT = { danger: "text-danger", warn: "text-warn" } as const;
/** One alarm, one wash: red failed, amber needs attention. */
const WASH = { danger: "bg-danger/10", warn: "bg-warn/10" } as const;
export type BoxTone = keyof typeof TINT;

const LINE =
	"flex h-7 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-body touch:h-auto touch:min-h-11 touch:py-1";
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
	part,
	is,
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
	/** What it named has ended or could not be read: drawn dim. */
	quiet?: boolean;
	/** Set on a row that unfolds `children` under it. */
	open?: boolean;
	onOpen?: (() => void) | undefined;
	link?: LinkProps;
	factId?: FactId;
	/** The part of the box it is and the state it is in, as `details.surface.ts` names them. */
	part?: string;
	is?: string;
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
					"flex min-w-0 flex-1 items-center gap-1 transition-colors duration-(--dur-base) ease-(--ease-out)",
					quiet ? "text-text-3" : "text-text-2",
				)}
			>
				{typeof label === "string" ? (
					<Text overflow="truncate" told={!!hint}>
						{label}
					</Text>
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
		"data-part": part,
		"data-is": is,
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

/** A small control on a row: 24 px, and a finger's 36 on touch. */
export const SMALL =
	"flex h-6 shrink-0 items-center justify-center rounded-control text-meta outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=open]:bg-surface-3 touch:h-9";

/** The rows past a list's room, with the state among them that presses most. */
export function BoxMore({
	id,
	count,
	what,
	mark,
	onOpen,
}: {
	id: string;
	count: number;
	what: string;
	mark?: ReactNode;
	onOpen: () => void;
}) {
	return (
		<button
			type="button"
			aria-label={`${count} more ${what}`}
			onClick={onOpen}
			data-testid={`details-${id}`}
			className="flex h-7 w-full items-center justify-between rounded-control px-2 pl-8 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset touch:h-11"
		>
			{count} more
			{mark}
		</button>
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

/** The one line a box shows until it knows what it holds. */
export function BoxWait({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<div className={LINE} aria-busy>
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
