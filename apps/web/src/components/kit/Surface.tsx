// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Slot from "@radix-ui/react-slot";
import { MoreHorizontal } from "lucide-react";
import {
	lazy,
	type ReactElement,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { ActionId, SurfaceCtx, SurfaceId } from "@/lib/actions/actions";
import { setActiveSurface } from "@/lib/actions/active-surface";
import type { RowDress } from "@/lib/actions/menu-entries";
import { contextIds } from "@/lib/actions/surface-menus";
import { useAfterFirstContent } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { focusable, type Press, Pressed, useContextTrigger } from "./Menu";
import { useRegistry } from "./registry-load";
import type { SurfaceListProps, SurfaceSection } from "./SurfaceMenus";

// The menus read the registry; a surface draws without it and loads them when asked
// (#1101 category 12).
type Menus = typeof import("./SurfaceMenus");
let loaded: Menus | null = null;
const menus = () =>
	import("./SurfaceMenus").then((m) => {
		loaded = m;
		return m;
	});
const SurfaceMenuAt = lazy(() =>
	menus().then((m) => ({ default: m.SurfaceMenuAt })),
);
const SurfaceMoreMenu = lazy(() =>
	menus().then((m) => ({ default: m.SurfaceMoreMenu })),
);

/**
 * A registered object on screen (#1125): it carries `data-surface`, opens the
 * surface's context menu on right-click, Shift+F10, the Menu key and a long
 * press, and becomes the palette's focused surface on focus or right-click.
 */
export function Surface<S extends SurfaceId>({
	id,
	ctx,
	dress,
	children,
}: {
	id: S;
	ctx: SurfaceCtx<S>;
	/** As on its ⋯ menu, so a right-click says the same. */
	dress?: Partial<Record<ActionId, RowDress>>;
	children: ReactElement;
}) {
	const latest = useRef(ctx);
	latest.current = ctx;
	const mark = () => setActiveSurface({ id, ctx: () => latest.current });
	const registry = useRegistry();
	const { at, close, handlers } = useContextTrigger();
	// Until the registry loads a surface offers its menu; after, only with menu rows.
	const offers = !registry || contextIds(registry.surfaceById(id)).length > 0;
	const current = useCallback(() => latest.current, []);
	return (
		<>
			<Slot.Root
				ref={offers ? focusable : undefined}
				data-surface={id}
				onFocusCapture={mark}
				onContextMenuCapture={mark}
				{...(offers ? handlers : {})}
			>
				{children}
			</Slot.Root>
			{at && (
				<Suspense fallback={null}>
					<SurfaceMenuAt
						id={id}
						ctx={current}
						dress={dress}
						at={at}
						onClose={close}
					/>
				</Suspense>
			)}
		</>
	);
}

const MORE =
	"flex size-6 items-center justify-center rounded-control text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-3";

/** The surface's visible ⋯ menu, with the same rows its registry lists under `more`. */
export function SurfaceMore<S extends SurfaceId>({
	id,
	ctx,
	trigger,
	className,
	side,
	align,
	open,
	onOpenChange,
	lead,
	dress,
}: {
	id: S;
	ctx: SurfaceCtx<S>;
	/** Other objects' sections first, as a run's header shows its thread's. */
	lead?: readonly SurfaceSection[];
	/** Its own name, or why it cannot run here, for some of the rows. */
	dress?: Partial<Record<ActionId, RowDress>>;
	/** A custom trigger; the default is the kit's ⋯ button. */
	trigger?: ReactNode;
	className?: string;
	side?: "top" | "bottom";
	align?: "start" | "end";
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const ready = useAfterFirstContent();
	const [pressed, setPressed] = useState<Press | false>(false);
	const handoff = useRef(false);
	const registry = useRegistry();
	const triggerOf = (label: string) =>
		trigger ?? (
			<button
				type="button"
				aria-label={label}
				className={cn(MORE, className)}
				data-testid={`${id}-more`}
			>
				<MoreHorizontal className="size-3.5" aria-hidden />
			</button>
		);
	const held = (
		<Pressed
			handoff={handoff}
			onPress={(by) => {
				setPressed(by);
				onOpenChange?.(true);
			}}
		>
			{triggerOf(registry?.surfaceById(id)?.label ?? "Actions")}
		</Pressed>
	);
	if (!ready && !pressed) return held;
	return (
		<Suspense fallback={held}>
			<SurfaceMoreMenu
				id={id}
				ctx={ctx}
				trigger={triggerOf}
				side={side}
				align={align}
				open={open}
				onOpenChange={onOpenChange}
				defaultOpen={pressed || undefined}
				handoff={handoff}
				lead={lead}
				dress={dress}
			/>
		</Suspense>
	);
}

/** The rows of the surface's ⋯ menu as a list on the page, the same in look, order and words. */
export function SurfaceList<S extends SurfaceId>(props: SurfaceListProps<S>) {
	// No Suspense: React holds a fallback 300 ms, and the page would open blank with the code in hand.
	const [now, setNow] = useState(loaded);
	const [failed, setFailed] = useState<Error>();
	useEffect(() => {
		if (now) return;
		let live = true;
		menus().then(
			(m) => {
				if (live) setNow(m);
			},
			(e: Error) => {
				if (live) setFailed(e);
			},
		);
		return () => {
			live = false;
		};
	}, [now]);
	// The page's fault boundary says so and offers to load it again.
	if (failed) throw failed;
	return now && <now.SurfaceRows {...props} />;
}
