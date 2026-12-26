// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type Announcements,
	type CollisionDetection,
	closestCenter,
	DndContext,
	DragOverlay,
	KeyboardSensor,
	MouseSensor,
	pointerWithin,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from "@dnd-kit/sortable";
import { GripVertical, SlidersHorizontal } from "lucide-react";
import {
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type ReactNode,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	ContextMenuAt,
	type MenuEntry,
	useContextTrigger,
} from "@/components/kit/Menu";
import { Hint } from "@/components/shared/Hint";
import { cn } from "@/lib/utils";
import {
	type BoxBlockId,
	boxBlocks,
	boxItems,
} from "@/registry/closed/box-item";
import {
	boxPrefs,
	moveBoxBlock,
	resetBox,
	toggleBoxItem,
	undoBox,
	useBoxPrefs,
} from "./box-prefs";

export interface BoxBlock {
	/** The block's own control, at the right of its label. */
	end?: ReactNode;
	body: ReactNode;
}

const labelOf = (id: BoxBlockId) => boxBlocks.get(id).label;

/** Runs without closing the menu, so a person ticks several in one go. */
const keepOpen = (run: () => void) => (e?: Event) => {
	e?.preventDefault();
	run();
};

/** What the box can show, a tick on each that does, then Undo and Reset. */
function chooserEntries(): MenuEntry[] {
	const { shows, changed, canUndo } = boxPrefs();
	return [
		...boxBlocks.members.flatMap((b): MenuEntry[] => [
			{
				id: `box-${b}`,
				label: labelOf(b),
				disabled: true,
				onSelect: () => {},
			},
			...boxItems.members
				.filter((i) => boxItems.get(i).block === b)
				.map((i) => ({
					id: `box-${i}`,
					label: boxItems.get(i).label,
					checked: shows(i),
					onSelect: keepOpen(() => toggleBoxItem(i)),
				})),
			{ id: `sep-${b}`, separator: true },
		]),
		{
			id: "box-undo",
			label: "Undo",
			disabled: !canUndo,
			onSelect: keepOpen(undoBox),
		},
		{
			id: "box-reset",
			label: "Reset to default",
			disabled: !changed,
			onSelect: keepOpen(resetBox),
		},
	];
}

const HEAD_BUTTON =
	"flex shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:text-text-1 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset touch:size-9 touch:opacity-100";

function Block({
	id,
	block,
	first,
	line,
	onStep,
	choose,
}: {
	id: BoxBlockId;
	block: BoxBlock;
	first: boolean;
	/** Where a block let go now would land. */
	line: "top" | "bottom" | null;
	onStep: (by: -1 | 1) => void;
	choose: ReactNode;
}) {
	const {
		setNodeRef,
		setActivatorNodeRef,
		attributes,
		listeners,
		isDragging,
		active,
	} = useSortable({ id });
	const step = (e: KeyboardEvent<HTMLButtonElement>) => {
		const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
		// Picked up with Space, the arrows are the drag's.
		if (!by || active) return listeners?.onKeyDown?.(e);
		e.preventDefault();
		onStep(by);
		const grip = e.currentTarget;
		// Moving its node drops focus in some browsers.
		requestAnimationFrame(() => grip.focus());
	};
	return (
		<section
			ref={setNodeRef}
			aria-label={labelOf(id)}
			data-block={id}
			className={cn(
				"group/block relative flex flex-col px-1.5 pt-1 pb-1.5",
				isDragging && "opacity-40",
			)}
		>
			{!first && (
				<div
					aria-hidden
					className="absolute inset-x-3.5 top-0 h-px bg-hairline"
				/>
			)}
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
			<div className="flex h-7 items-center gap-1 pl-2 touch:h-10">
				{/* The whole label drags, on touch after a short hold; the grip shows it and takes the keys. */}
				<h3
					onMouseDown={listeners?.onMouseDown as (e: MouseEvent) => void}
					onTouchStart={listeners?.onTouchStart as () => void}
					className="flex h-full flex-1 cursor-grab select-none items-center font-medium text-meta text-text-3 [-webkit-touch-callout:none] active:cursor-grabbing"
				>
					{labelOf(id)}
				</h3>
				{choose}
				{block.end}
				<Hint label="Drag, or press the up and down keys, to move">
					<button
						ref={setActivatorNodeRef}
						type="button"
						{...attributes}
						{...listeners}
						onKeyDown={step}
						aria-keyshortcuts="ArrowUp ArrowDown Space"
						aria-label={`Move ${labelOf(id)}`}
						data-testid={`details-grip-${id}`}
						className={cn(
							HEAD_BUTTON,
							"absolute top-2.5 left-0 h-4 w-3.5 cursor-grab touch-none opacity-0 active:cursor-grabbing group-hover/block:opacity-100 touch:static",
						)}
					>
						<GripVertical aria-hidden className="size-3 touch:size-3.5" />
					</button>
				</Hint>
			</div>
			{block.body}
		</section>
	);
}

/** The block under the pointer; with none, or by keyboard, the nearest. */
const under: CollisionDetection = (a) => {
	const hit = pointerWithin(a);
	return hit.length ? hit : closestCenter(a);
};

const said = (id: string | number) => labelOf(id as BoxBlockId);
const announcements: Announcements = {
	onDragStart: ({ active }) => `Picked up ${said(active.id)}`,
	onDragOver: ({ active, over }) =>
		over ? `${said(active.id)} is at ${said(over.id)}` : undefined,
	onDragEnd: ({ active, over }) =>
		over
			? `${said(active.id)} moved to ${said(over.id)}`
			: `${said(active.id)} put back`,
	onDragCancel: ({ active }) => `${said(active.id)} put back`,
};

/**
 * The box's frame: its blocks in the person's order, each under its label. A label or its grip
 * moves a block; right-click, or the button on the first label, chooses what shows.
 */
export function BoxFrame({
	blocks,
	className,
}: {
	/** A block with no row is left out, its label too. */
	blocks: Partial<Record<BoxBlockId, BoxBlock>>;
	className?: string;
}) {
	const { order, shows } = useBoxPrefs();
	const { at, close, handlers } = useContextTrigger();
	const [from, setFrom] = useState<{ x: number; y: number } | null>(null);
	const [drag, setDrag] = useState<{
		id: BoxBlockId;
		over: BoxBlockId | null;
	} | null>(null);
	const root = useRef<HTMLElement>(null);
	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
		useSensor(TouchSensor, {
			activationConstraint: { delay: 220, tolerance: 8 },
		}),
		useSensor(KeyboardSensor, {
			coordinateGetter: sortableKeyboardCoordinates,
		}),
	);
	const shown = order.filter((b) => blocks[b]);
	const lifted = drag ? shown.indexOf(drag.id) : -1;
	const point = at ?? from;
	const choose = (
		<Hint label="Choose what shows">
			<button
				type="button"
				aria-label="Choose what shows"
				aria-haspopup="menu"
				onClick={(e) => {
					const b = e.currentTarget.getBoundingClientRect();
					setFrom({ x: b.left, y: b.bottom + 4 });
				}}
				data-testid="details-choose"
				className={cn(
					HEAD_BUTTON,
					"size-6 opacity-0 hover:bg-surface-3 group-hover/box:opacity-100",
				)}
			>
				<SlidersHorizontal aria-hidden className="size-3.5" />
			</button>
		</Hint>
	);
	const allHidden = !boxItems.members.some(shows);
	if (!shown.length && !allHidden) return null;
	return (
		<section
			ref={root}
			aria-label="Details"
			tabIndex={-1}
			data-testid="details-card"
			className={cn(
				"group/box flex min-h-0 flex-col overflow-y-auto overscroll-contain outline-none",
				className,
			)}
			{...handlers}
			// A finger's long press belongs to the rows and the drag; the button opens this on touch.
			onPointerDown={(e: PointerEvent<HTMLElement>) => {
				if (e.pointerType !== "touch") handlers.onPointerDown(e);
			}}
		>
			<DndContext
				sensors={sensors}
				collisionDetection={under}
				accessibility={{ announcements }}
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
				{/* The blocks hold still while one is lifted; a line shows where it lands. */}
				<SortableContext items={shown} strategy={() => null}>
					{shown.map((id, i) => (
						<Block
							key={id}
							id={id}
							block={blocks[id] as BoxBlock}
							first={i === 0}
							choose={i === 0 && choose}
							line={
								drag?.over === id && drag.id !== id
									? lifted < i
										? "bottom"
										: "top"
									: null
							}
							onStep={(by) => {
								const to = shown[i + by];
								if (to) moveBoxBlock(id, to);
							}}
						/>
					))}
				</SortableContext>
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
			{shown.length === 0 && (
				<div className="flex h-11 items-center gap-2 px-3.5 text-body text-text-3">
					<span className="flex-1">Nothing chosen to show</span>
					{choose}
				</div>
			)}
			{point && !drag && (
				<ContextMenuAt
					at={point}
					entries={chooserEntries}
					label="Show in details"
					onClose={() => {
						close();
						setFrom(null);
						// Hiding or moving rows can redraw the button the menu came from.
						requestAnimationFrame(() => {
							if (document.activeElement === document.body)
								root.current
									?.querySelector<HTMLElement>("[data-testid=details-choose]")
									?.focus({ preventScroll: true });
						});
					}}
				/>
			)}
		</section>
	);
}
