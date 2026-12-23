// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ReactNode, useEffect } from "react";
import type { ActionId, SurfaceCtx, SurfaceId } from "./actions";
import type { Handoff, Press } from "./Menu";
import { ContextMenuAt, Menu } from "./MenuImpl";
import type { RowDress } from "./menu-entries";
import { surfaceById, surfaceEntries } from "./registry";
import { contextIds } from "./surface-menus";

// A surface's menus with the registry they read: loaded after the first content, or when a
// menu is asked for (#1101 category 12).

/** The surface's context menu at a point; a surface with no context rows closes it at once. */
export function SurfaceMenuAt<S extends SurfaceId>({
	id,
	ctx,
	at,
	onClose,
}: {
	id: S;
	ctx: () => SurfaceCtx<S>;
	at: { x: number; y: number };
	onClose: () => void;
}) {
	const surface = surfaceById(id);
	const none = contextIds(surface).length === 0;
	useEffect(() => {
		if (none) onClose();
	}, [none, onClose]);
	if (none || !surface) return null;
	return (
		<ContextMenuAt
			at={at}
			label={surface.label}
			entries={() => surfaceEntries(id, "context", ctx())}
			onClose={onClose}
		/>
	);
}

/** Another object's `more` rows shown first in one menu, behind a separator (#1101). */
export interface SurfaceSection {
	id: SurfaceId;
	ctx: SurfaceCtx<SurfaceId>;
}

/** The surface's visible ⋯ menu, with the same rows its registry lists under `more`. */
export function SurfaceMoreMenu<S extends SurfaceId>({
	id,
	ctx,
	trigger,
	side,
	align,
	open,
	onOpenChange,
	defaultOpen,
	handoff,
	lead = [],
	dress,
}: {
	id: S;
	ctx: SurfaceCtx<S>;
	/** Sections of other objects before this surface's rows: a thread before its incident. */
	lead?: readonly SurfaceSection[];
	dress?: Partial<Record<ActionId, RowDress>>;
	trigger: (label: string) => ReactNode;
	side?: "top" | "bottom";
	align?: "start" | "end";
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	defaultOpen?: Press;
	handoff?: Handoff;
}) {
	const label = surfaceById(id)?.label ?? "Actions";
	return (
		<Menu
			label={label}
			entries={[
				...lead.flatMap((sec, i) => [
					...surfaceEntries(sec.id, "more", sec.ctx),
					{ id: `sep-lead-${i}`, separator: true as const },
				]),
				...surfaceEntries(id, "more", ctx, dress),
			]}
			side={side}
			align={align}
			open={open}
			onOpenChange={onOpenChange}
			defaultOpen={defaultOpen}
			handoff={handoff}
			trigger={trigger(label)}
		/>
	);
}
