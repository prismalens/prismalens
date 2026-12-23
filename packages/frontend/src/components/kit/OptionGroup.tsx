// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type LucideIcon, RotateCcw } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { Hint } from "@/components/shared/Hint";
import { cn } from "@/lib/utils";
import { plainKey } from "./edges";

export interface GroupOption {
	id: string;
	/** What fits the option's place. */
	name: string;
	/** Its accessible name where `name` is cut short. */
	fullName?: string;
	icon?: LucideIcon;
	/** The icon and word's colour while chosen, from its mark. */
	onClass?: string;
	/** Its tooltip; on an unavailable option, why it can't be picked. */
	hint?: string;
	/** It keeps its place, dimmed. */
	unavailable?: boolean;
	testId?: string;
}

const STEP: Record<string, 1 | -1> = {
	ArrowDown: 1,
	ArrowRight: 1,
	ArrowUp: -1,
	ArrowLeft: -1,
};
const TOLD_MS = 3000;

/**
 * A short choice shown whole: a label and one strip of equal places, the same for every agent, so
 * nothing moves when the agent does. One tab stop. A pick applies at once, so arrows only move
 * focus and Enter or Space picks (APG's radio group in a toolbar); Radix's group picks as it moves.
 */
export function OptionGroup({
	label,
	options,
	value,
	onChange,
	locked,
	instead,
	reset,
	testId,
}: {
	label: string;
	options: GroupOption[];
	value: string;
	/** Also called for the chosen option: it can stand for a stored level the agent lowered. */
	onChange: (id: string) => void;
	/** Why none of them can be picked now. */
	locked?: string;
	/** A few words in the strip's place, when there is nothing to pick. */
	instead?: string;
	/** Back to a value with no place in the strip; a button beside the label, which moves nothing. */
	reset?: { label: string; onReset: () => void };
	testId?: string;
}) {
	const heading = useId();
	const [focused, setFocused] = useState<string | null>(null);
	// A tap on an unavailable option says why, where a hover never comes.
	const [told, setTold] = useState<string | null>(null);
	useEffect(() => {
		if (!told) return;
		const t = setTimeout(() => setTold(null), TOLD_MS);
		return () => clearTimeout(t);
	}, [told]);
	const has = (id: string | null) => options.some((o) => o.id === id);
	// The one tab stop: where focus is, else the chosen option, else the first that can be picked.
	const stop = has(focused)
		? focused
		: has(value)
			? value
			: (options.find((o) => !o.unavailable) ?? options[0])?.id;
	const keys = (e: KeyboardEvent<HTMLElement>) => {
		const by = STEP[e.key];
		if (!by || !plainKey(e)) return;
		e.preventDefault();
		const all = [
			...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
		];
		const at = all.indexOf(document.activeElement as HTMLElement);
		all[(at + by + all.length) % all.length]?.focus();
	};
	return (
		<div
			className="grid grid-cols-[76px_minmax(0,1fr)] items-center max-sm:grid-cols-1 max-sm:gap-1"
			data-option-group={testId}
		>
			<div className="flex items-center gap-0.5 px-1 text-meta text-text-3 max-sm:h-4">
				<span id={heading}>{label}</span>
				{reset && !locked && (
					<Hint label={reset.label} side="top">
						<button
							type="button"
							aria-label={reset.label}
							onClick={(e) => {
								reset.onReset();
								// The button goes with the pick; focus stays in its row.
								e.currentTarget
									.closest("[data-option-group]")
									?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')
									?.focus();
							}}
							className="inline-flex size-6 items-center justify-center rounded-control hover:text-text-1 max-sm:size-11"
						>
							<RotateCcw aria-hidden className="size-3 stroke-[1.75]" />
						</button>
					</Hint>
				)}
			</div>
			{instead ? (
				<p className="flex h-[30px] items-center justify-center rounded-surface bg-surface-3 px-2 text-meta text-text-2 max-sm:h-11">
					{instead}
				</p>
			) : (
				<div
					role="radiogroup"
					aria-labelledby={heading}
					aria-disabled={locked ? true : undefined}
					onKeyDown={keys}
					onBlur={(e) => {
						if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null);
					}}
					data-testid={testId}
					className="grid h-[30px] auto-cols-fr grid-flow-col rounded-surface bg-surface-3 p-0.5 max-sm:h-11"
				>
					{options.map((o) => {
						const on = o.id === value;
						const off = !!locked || !!o.unavailable;
						const hint = locked ?? o.hint;
						const option = (
							// biome-ignore lint/a11y/useSemanticElements: a native radio picks as the arrows move
							<button
								key={o.id}
								type="button"
								role="radio"
								aria-checked={on}
								aria-label={o.fullName ?? o.name}
								aria-disabled={off || undefined}
								tabIndex={o.id === stop ? 0 : -1}
								onFocus={() => setFocused(o.id)}
								onClick={() => (off ? setTold(o.id) : onChange(o.id))}
								data-on={on || undefined}
								data-testid={o.testId}
								className={cn(
									"flex min-w-0 items-center justify-center gap-1 rounded-control px-0.5 text-meta whitespace-nowrap text-text-2 focus-visible:outline-offset-0",
									on && "bg-surface-4 font-medium",
									on && (o.onClass ?? "text-text-1"),
									off ? "cursor-default" : "hover:text-text-1",
									o.unavailable && !on && "opacity-40",
								)}
							>
								{o.icon && (
									<o.icon
										aria-hidden
										className="size-3.5 shrink-0 stroke-[1.75]"
									/>
								)}
								{o.name}
							</button>
						);
						return hint ? (
							<Hint key={o.id} label={hint} side="top" open={told === o.id}>
								{option}
							</Hint>
						) : (
							option
						);
					})}
				</div>
			)}
		</div>
	);
}
