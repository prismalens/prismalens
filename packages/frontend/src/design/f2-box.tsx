// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Design experiment: the details box's frame. Every thread has the same blocks in the same order;
// the person hides items with right-click and moves blocks by their grip, on this device.
import { type CollisionDetection, closestCenter, DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { GripVertical, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ContextMenuAt, type MenuEntry, useContextTrigger } from "@/components/kit/Menu";
import { cn } from "@/lib/utils";

export const BLOCKS = { workspace: "Workspace", code: "Code", agents: "Agents" } as const;
export type BlockId = keyof typeof BLOCKS;
/** What the box can show, top to bottom; `off` items start hidden. */
const ITEMS = [
	{ id: "place", label: "Project folder", block: "workspace" },
	{ id: "machine", label: "Computer", block: "workspace", off: true },
	{ id: "branch", label: "Branch", block: "code" },
	{ id: "changes", label: "Changes", block: "code" },
	{ id: "pr", label: "Pull request", block: "code" },
	{ id: "git", label: "Next git step", block: "code" },
	{ id: "context", label: "Context used", block: "agents" },
	{ id: "limits", label: "Plan limits", block: "agents" },
	{ id: "schedule", label: "Schedule", block: "agents" },
	{ id: "subs", label: "Sub-agents", block: "agents" },
] as const satisfies readonly { id: string; label: string; block: BlockId; off?: boolean }[];
export type ItemId = (typeof ITEMS)[number]["id"];

const KEY = "f2boxprefs";
/** Only what differs from the default is kept, so a new item shows for everyone. */
interface Prefs { order: BlockId[]; flipped: string[] }
const NONE: Prefs = { order: [], flipped: [] };
let prefs: Prefs | null = null;
/** What the last change replaced, so one press brings it back. */
let undone: Prefs | null = null;
const heard = new Set<() => void>();
const read = (): Prefs => {
	if (typeof localStorage === "undefined") return NONE;
	prefs ??= { ...NONE, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>) };
	return prefs;
};
const write = (next: Prefs) => {
	undone = read();
	prefs = next;
	localStorage.setItem(KEY, JSON.stringify(next));
	for (const f of heard) f();
};
const all = Object.keys(BLOCKS) as BlockId[];

export function useBoxPrefs() {
	const p = useSyncExternalStore((f) => { heard.add(f); return () => heard.delete(f); }, read, () => NONE);
	const order = [...p.order.filter((b) => all.includes(b)), ...all.filter((b) => !p.order.includes(b))];
	const shows = (id: ItemId) => {
		const item = ITEMS.find((i) => i.id === id);
		return p.flipped.includes(id) === !!(item && "off" in item && item.off);
	};
	return { order, shows, changed: p.flipped.length + p.order.length > 0 };
}

/** The right-click list: a tick per item, then Reset. It stays open while the person ticks. */
function useChooser() {
	const { shows, changed } = useBoxPrefs();
	const keep = (run: () => void) => ((e?: Event) => { e?.preventDefault?.(); run(); }) as () => void;
	return (): MenuEntry[] => [
		...ITEMS.flatMap((i, n): MenuEntry[] => [
			...(ITEMS[n - 1]?.block !== i.block ? [{ id: `sep-${i.id}`, separator: true as const }, { id: `f2-head-${i.block}`, label: BLOCKS[i.block], disabled: true, onSelect: () => {} }] : []),
			{
				id: `f2-${i.id}`,
				label: i.label,
				checked: shows(i.id),
				onSelect: keep(() => write({ ...read(), flipped: read().flipped.includes(i.id) ? read().flipped.filter((x) => x !== i.id) : [...read().flipped, i.id] })),
			},
		]),
		{ id: "sep-reset", separator: true },
		{ id: "f2-undo", label: "Undo", disabled: !undone, onSelect: keep(() => { const to = undone; if (to) { write(to); undone = null; } }) },
		{ id: "f2-reset", label: "Reset to default", disabled: !changed, onSelect: keep(() => write(NONE)) },
	];
}

export interface Block {
	/** The block's one action, at the right of its label. */
	end?: ReactNode;
	body: ReactNode;
}

function Moving({ id, block, first, line, choose, onMove }: { onMove: (by: -1 | 1) => void; choose: ReactNode; id: BlockId; block: Block; first: boolean; line: "top" | "bottom" | null }) {
	const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useSortable({ id });
	return (
		<section ref={setNodeRef} aria-label={BLOCKS[id]} data-block={id} className={cn("group/block relative flex flex-col px-1.5 pt-1 pb-1.5", !first && "border-t border-hairline!", isDragging && "opacity-40")}>
			{line && <span aria-hidden data-testid="f2-drop-line" className={cn("absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent", line === "top" ? "-top-px" : "-bottom-px")} />}
			<div className="flex h-7 items-center pl-2 pointer-coarse:h-9 pointer-coarse:pl-3">
					<button
						ref={setActivatorNodeRef}
						type="button"
						{...attributes}
						{...listeners}
						onKeyDown={(e) => {
							const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
							if (!by) return;
							e.preventDefault();
							onMove(by);
							const grip = e.currentTarget;
							requestAnimationFrame(() => grip.focus());
						}}
						aria-keyshortcuts="ArrowUp ArrowDown"
						aria-label={`Move ${BLOCKS[id]}`}
						title="Drag, or press Up and Down, to move"
						className="absolute top-2.5 left-0 flex h-4 w-3.5 cursor-grab touch-none items-center justify-center rounded-[3px] text-text-3 opacity-0 outline-none hover:text-text-1 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset active:cursor-grabbing group-hover/block:opacity-100 pointer-coarse:top-3.5 pointer-coarse:opacity-60 touch:min-h-0! touch:min-w-0!"
					>
						<GripVertical aria-hidden className="size-3" />
					</button>
				{/* The whole label drags, on touch after a short hold; the grip shows that it does and takes the keyboard. */}
				<h3 onMouseDown={listeners?.onMouseDown as never} onTouchStart={listeners?.onTouchStart as never} onContextMenu={(e) => window.matchMedia("(pointer: coarse)").matches && e.stopPropagation()} className="m-0 flex h-full flex-1 cursor-grab select-none items-center font-medium text-meta text-text-3 [-webkit-touch-callout:none] active:cursor-grabbing">{BLOCKS[id]}</h3>
				{first && choose}
				{block.end}
			</div>
			{block.body}
		</section>
	);
}

const underPointer: CollisionDetection = (a) => {
	const hit = pointerWithin(a);
	return hit.length ? hit : closestCenter(a);
};

/** The frame: blocks in the person's order, each under its label, with a thin line between them. */
export function Blocks({ blocks, className }: { blocks: Partial<Record<BlockId, Block>>; className?: string }) {
	const { order } = useBoxPrefs();
	const chooser = useChooser();
	const { at, close, handlers } = useContextTrigger();
	const [from2, setFrom] = useState<{ x: number; y: number } | null>(null);
	const point = at ?? from2;
	const [drag, setDrag] = useState<{ id: BlockId; over: BlockId | null } | null>(null);
	const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 4 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }));
	const shown = order.filter((b) => blocks[b]);
	const from = drag ? shown.indexOf(drag.id) : -1;
	return (
		<section aria-label="Details" data-testid="details-card" className={cn("group/box outline-none", className)} {...handlers}>
			<DndContext
				sensors={sensors}
				collisionDetection={underPointer}
				modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
				onDragStart={(e) => setDrag({ id: e.active.id as BlockId, over: null })}
				onDragOver={(e) => setDrag((d) => d && { ...d, over: (e.over?.id as BlockId) ?? null })}
				onDragCancel={() => setDrag(null)}
				onDragEnd={({ active, over }) => {
					setDrag(null);
					if (!over || over.id === active.id) return;
					const next = order.filter((b) => b !== active.id);
					const to = over.id as BlockId;
					next.splice(next.indexOf(to) + (order.indexOf(active.id as BlockId) < order.indexOf(to) ? 1 : 0), 0, active.id as BlockId);
					write({ ...read(), order: next.join() === all.join() ? [] : next });
				}}
			>
				<SortableContext items={shown} strategy={() => null}>
					{shown.map((id, i) => (
						<Moving key={id} id={id} onMove={(by) => {
							const to = shown[i + by];
							if (!to) return;
							const next = order.map((b) => (b === id ? to : b === to ? id : b));
							write({ ...read(), order: next.join() === all.join() ? [] : next });
						}} block={blocks[id] as Block} first={i === 0} choose={
							<button type="button" data-choose="" aria-label="Choose what shows" title="Choose what shows" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setFrom({ x: b.left, y: b.bottom + 4 }); }} className="mr-1 flex size-6 items-center justify-center rounded-control text-text-3 opacity-0 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent group-hover/box:opacity-100 pointer-coarse:opacity-100">
								<SlidersHorizontal aria-hidden className="size-3.5" />
							</button>
						} line={drag?.over === id && drag.id !== id ? (from < i ? "bottom" : "top") : null} />
					))}
				</SortableContext>
				{drag && createPortal(
					<DragOverlay dropAnimation={null}>
						<span className="ml-2 inline-flex h-7 items-center rounded-control bg-surface-3 px-2.5 text-meta text-text-1 shadow-(--shadow-raised)">{BLOCKS[drag.id]}</span>
					</DragOverlay>,
					document.body,
				)}
			</DndContext>
			{shown.length === 0 && <p className="m-0 px-3 py-2.5 text-body text-text-3">Right-click to choose what shows here</p>}
			{point && !drag && <ContextMenuAt at={point} entries={chooser} label="Show in details" onClose={() => {
				close();
				setFrom(null);
				// Reset can redraw the button it was opened from; its new one takes focus.
				setTimeout(() => document.activeElement === document.body && document.querySelector<HTMLElement>("[data-testid=details-card] [data-choose]")?.focus({ preventScroll: true }), 60);
			}} />}
		</section>
	);
}
