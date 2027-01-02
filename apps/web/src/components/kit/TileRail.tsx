// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
} from "react";
import { Hint } from "@/components/shared/Hint";
import { plainKey } from "@/lib/edges";

export interface Tile {
	id: string;
	name: string;
	face: (on: boolean) => ReactNode;
	/** An action tile (Add agent): it runs on Enter or a click, never on focus. */
	run?: () => void;
	testId?: string;
}

/**
 * A picker's rail (#1335, KIT1-2): a vertical **filter** tablist (no panels), one tab stop, with
 * the action tiles below it on the same arrow path (edges `rail-last` ↔ `rail-action`): Down from
 * the last tile reaches Add agent without running it, Down from there wraps to the first tile,
 * Up reverses. Focus moves at once and selects a tile; Right goes to the search. Radix's roving
 * group defers its focus move a task and has no slot for an action beside the tabs.
 */
export function TileRail({
	label,
	tiles,
	value,
	onChange,
	toSearch,
	railRef,
}: {
	label: string;
	tiles: Tile[];
	value: string;
	onChange: (id: string) => void;
	toSearch: () => void;
	railRef: RefObject<HTMLDivElement | null>;
}) {
	const shows = tiles.filter((t) => !t.run);
	const actions = tiles.filter((t) => t.run);
	// The order never changes, so the tile in force can start below the rail's edge.
	useEffect(() => {
		if (value)
			railRef.current
				?.querySelector("[data-on]")
				?.scrollIntoView?.({ block: "nearest" });
	}, [value, railRef]);
	const keys = (e: KeyboardEvent<HTMLButtonElement>) => {
		if (!plainKey(e)) return;
		if (e.key === "ArrowRight") {
			e.preventDefault();
			toSearch();
			return;
		}
		const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (!by) return;
		e.preventDefault();
		// The buttons' DOM order is `[...shows, ...actions]`, the order they draw in.
		const pane = railRef.current?.parentElement;
		const all = [
			...(pane?.querySelectorAll<HTMLButtonElement>("button") ?? []),
		];
		const i = (all.indexOf(e.currentTarget) + by + all.length) % all.length;
		all[i]?.focus();
		const next = shows[i];
		if (next) onChange(next.id);
	};
	// The tablist scrolls, so an outline outside a tile would be clipped: draw it inside.
	const look =
		"relative flex size-9 shrink-0 items-center justify-center rounded-control focus-visible:-outline-offset-2 text-text-2 hover:bg-surface-3 hover:text-text-1 data-[on]:bg-surface-3 data-[on]:text-text-1";
	return (
		<div
			className="relative mr-1 flex shrink-0 flex-col items-center gap-1 py-0.5 pr-1 after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-hairline"
			data-behaviour="picker-rail"
		>
			<div
				ref={railRef}
				role="tablist"
				aria-orientation="vertical"
				aria-label={label}
				className="flex min-h-0 flex-col items-center gap-1 overflow-y-auto rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:gap-3 pointer-coarse:gap-3"
				data-testid="picker-rail"
			>
				{shows.map((t) => {
					const on = t.id === value;
					return (
						<Hint key={t.id} label={t.name} side="left">
							<button
								type="button"
								role="tab"
								aria-selected={on}
								aria-label={t.name}
								tabIndex={on ? 0 : -1}
								onClick={() => onChange(t.id)}
								onKeyDown={keys}
								data-on={on || undefined}
								data-testid={t.testId ?? `rail-${t.id}`}
								className={look}
							>
								{t.face(on)}
							</button>
						</Hint>
					);
				})}
			</div>
			<div className="mt-auto flex shrink-0 flex-col items-center">
				{actions.map((t) => (
					<Hint key={t.id} label={t.name} side="left">
						<button
							type="button"
							aria-label={t.name}
							onClick={() => t.run?.()}
							onKeyDown={keys}
							data-testid={t.testId ?? `rail-${t.id}`}
							className={look}
						>
							{t.face(false)}
						</button>
					</Hint>
				))}
			</div>
		</div>
	);
}
