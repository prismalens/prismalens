// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CollisionDetection,
	closestCenter,
	DndContext,
	DragOverlay,
	MouseSensor,
	pointerWithin,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { Plus, SlidersHorizontal } from "lucide-react";
import { type MouseEvent, type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu, Menu, type MenuEntry } from "@/components/kit/Menu";
import { Hint } from "@/components/shared/Hint";
import { Holds, usePresence } from "@/components/shared/Stay";
import { cn } from "@/lib/utils";
import {
	type BoxBlockId,
	boxBlock,
	boxBlocks,
} from "@/registry/closed/box-item";
import { SMALL } from "./BoxRow";
import {
	boxPrefs,
	moveBoxBlock,
	resetBox,
	toggleBoxBlock,
	useBoxPrefs,
} from "./box-prefs";
import { useEdge } from "./use-edge";

const labelOf = (id: BoxBlockId) => boxBlock(id).label;

/** Runs without closing the menu, so a person ticks several in one go. */
const keepOpen = (run: () => void) => (e?: Event) => {
	e?.preventDefault();
	run();
};

/** What shows, a tick on each section that does, then Reset. */
function showEntries(): MenuEntry[] {
	const { shows, changed } = boxPrefs();
	return [
		...boxBlocks.members.map((b) => ({
			id: `box-${b}`,
			label: labelOf(b),
			checked: shows(b),
			onSelect: keepOpen(() => toggleBoxBlock(b)),
		})),
		{ id: "sep-reset", separator: true },
		{
			id: "box-reset",
			label: "Reset to default",
			disabled: !changed,
			onSelect: keepOpen(resetBox),
		},
	];
}

/** A section's own menu: the way to move and hide it without a mouse. */
function sectionEntries(
	id: BoxBlockId,
	shown: readonly BoxBlockId[],
): MenuEntry[] {
	const free = shown.filter((b) => !boxBlock(b).last);
	const at = free.indexOf(id);
	const why = boxBlock(id).last
		? "It grows while the agent works, so it stays last"
		: undefined;
	const step = (by: -1 | 1): Partial<MenuEntry> & { onSelect: () => void } => {
		const to = at < 0 ? undefined : free[at + by];
		return {
			disabled: !to,
			...(why ? { why } : {}),
			onSelect: () => to && moveBoxBlock(id, to),
		};
	};
	return [
		{ id: "box-up", label: "Move up", ...step(-1) },
		{ id: "box-down", label: "Move down", ...step(1) },
		{ id: "sep-show", separator: true },
		...showEntries(),
	];
}

export interface BoxBlockContent {
	body: ReactNode;
	/** What its right-click offers above moving and hiding, for a section that is one row. */
	menu?: MenuEntry[];
	/** A section a person fills carries a + on its heading, and may stand empty. */
	add?: { part: string; label: string; onSelect: () => void };
}

/** A section that comes or goes fades; on its way out it holds no height, so the rest closes up. */
function Part({ block }: { block: ReactNode }) {
	const p = usePresence(!!block, block);
	if (p.gone) return null;
	return (
		<div
			inert={p.leaving}
			className={cn(
				"relative not-first:before:absolute not-first:before:inset-x-3.5 not-first:before:top-0 not-first:before:h-px not-first:before:bg-hairline",
				p.motion,
			)}
		>
			<div className={cn(p.leaving && "absolute inset-x-0 top-0")}>
				<Holds>{p.node}</Holds>
			</div>
		</div>
	);
}

function Block({
	id,
	shown,
	line,
	block,
}: {
	id: BoxBlockId;
	block: BoxBlockContent;
	shown: readonly BoxBlockId[];
	/** Where a section let go now would land. */
	line: "top" | "bottom" | null;
}) {
	const { heading, last } = boxBlock(id);
	const drag = useDraggable({ id, disabled: !!last });
	const drop = useDroppable({ id, disabled: !!last });
	const lift = {
		onMouseDown: drag.listeners?.onMouseDown as
			| ((e: MouseEvent) => void)
			| undefined,
	};
	return (
		<ContextMenu
			label={`${labelOf(id)} section`}
			entries={[
				...(block.menu?.length
					? [...block.menu, { id: "sep-move", separator: true } as const]
					: []),
				...sectionEntries(id, shown),
			]}
		>
			<section
				ref={(el) => {
					drag.setNodeRef(el);
					drop.setNodeRef(el);
				}}
				aria-label={labelOf(id)}
				data-block={id}
				className={cn(
					"relative flex flex-col p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset",
					drag.isDragging && "opacity-40",
				)}
				// A section with no heading is lifted by its own rows.
				{...(heading ? {} : lift)}
			>
				{line && (
					<div
						aria-hidden
						data-testid="details-drop-line"
						className={cn(
							"absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent",
							line === "top" ? "-top-px" : "-bottom-px",
						)}
					/>
				)}
				{heading && (
					<div className="flex items-center pr-1">
						<h3
							{...lift}
							className={cn(
								"m-0 flex h-7 min-w-0 flex-1 select-none items-center pl-2 font-medium text-meta text-text-3 touch:h-10",
								!last && "cursor-grab active:cursor-grabbing",
							)}
						>
							{labelOf(id)}
						</h3>
						{block.add && (
							<Hint label={block.add.label} side="left">
								<button
									type="button"
									aria-label={block.add.label}
									onClick={block.add.onSelect}
									data-testid={`details-add-${id}`}
									data-part={block.add.part}
									data-is="open"
									className={cn(
										SMALL,
										"w-6 text-text-3 hover:text-text-1 touch:w-9",
									)}
								>
									<Plus aria-hidden className="size-3.5" />
								</button>
							</Hint>
						)}
					</div>
				)}
				{block.body}
			</section>
		</ContextMenu>
	);
}

/** The section under the pointer; with none, the nearest. */
const under: CollisionDetection = (a) => {
	const hit = pointerWithin(a);
	return hit.length ? hit : closestCenter(a);
};

/**
 * The box's frame: its sections in the person's order. A heading, or a section's own rows where it
 * has none, drags it; every section's right-click moves it, hides it and brings others back.
 */
export function BoxFrame({
	blocks,
	className,
}: {
	/** A section with nothing in it is left out, its heading too. */
	blocks: Partial<Record<BoxBlockId, BoxBlockContent>>;
	className?: string;
}) {
	const { order, shows } = useBoxPrefs();
	const [drag, setDrag] = useState<{
		id: BoxBlockId;
		over: BoxBlockId | null;
	} | null>(null);
	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
	);
	const box = useRef<HTMLElement>(null);
	const inner = useRef<HTMLDivElement>(null);
	useEdge(box, inner);
	const shown = order.filter((b) => blocks[b] && shows(b));
	const lifted = drag ? shown.indexOf(drag.id) : -1;
	// Hidden to the last section, the box has no row left to right-click, so it keeps this one.
	if (!shown.length && boxBlocks.members.every(shows)) return null;
	return (
		<section
			ref={box}
			aria-label="Details"
			tabIndex={-1}
			data-testid="details-card"
			className={cn(
				"flex min-h-0 flex-col overflow-y-auto overscroll-contain outline-none",
				className,
			)}
		>
			<DndContext
				sensors={sensors}
				collisionDetection={under}
				modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
				onDragStart={({ active }) =>
					setDrag({ id: active.id as BoxBlockId, over: null })
				}
				onDragOver={({ over }) =>
					setDrag((d) => d && { ...d, over: (over?.id as BoxBlockId) ?? null })
				}
				onDragCancel={() => setDrag(null)}
				onDragEnd={({ active, over }) => {
					setDrag(null);
					if (over)
						moveBoxBlock(active.id as BoxBlockId, over.id as BoxBlockId);
				}}
			>
				<div ref={inner} className="flex shrink-0 flex-col">
					{order.map((id) => (
						<Part
							key={id}
							block={
								shown.includes(id) && (
									<Block
										id={id}
										block={blocks[id] as BoxBlockContent}
										shown={shown}
										line={
											drag?.over === id && drag.id !== id
												? lifted < shown.indexOf(id)
													? "bottom"
													: "top"
												: null
										}
									/>
								)
							}
						/>
					))}
				</div>
				{drag &&
					createPortal(
						<DragOverlay dropAnimation={null}>
							<span className="ml-2 inline-flex h-7 items-center rounded-control bg-surface-3 px-2.5 text-meta text-text-1 shadow-(--shadow-raised)">
								{labelOf(drag.id)}
							</span>
						</DragOverlay>,
						document.body,
					)}
			</DndContext>
			{!shown.length && (
				<div className="px-1.5">
					<Menu
						label="Show in details"
						align="end"
						entries={showEntries()}
						trigger={
							<button
								type="button"
								data-testid="details-choose"
								className="flex h-7 w-full items-center gap-2 rounded-control px-2 text-body text-text-3 outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset touch:h-11"
							>
								<SlidersHorizontal aria-hidden className="size-3.5" />
								Choose what shows
							</button>
						}
					/>
				</div>
			)}
		</section>
	);
}
