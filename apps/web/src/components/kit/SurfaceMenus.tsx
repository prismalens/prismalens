// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import { Toolbar } from "radix-ui";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import type { ActionId, SurfaceCtx, SurfaceId } from "@/lib/actions/actions";
import { admissionVersion, subscribeAdmission } from "@/lib/actions/admission";
import {
	commandEntries,
	liveRow,
	type RowDress,
} from "@/lib/actions/menu-entries";
import { surfaceById, surfaceEntries } from "@/lib/actions/registry";
import { contextIds } from "@/lib/actions/surface-menus";
import { cn } from "@/lib/utils";
import type { Handoff, Press } from "./Menu";
import { ContextMenuAt, Menu } from "./MenuImpl";
import { ariaKeys, MenuRow } from "./MenuRow";
import { ROW } from "./row";

// A surface's menus with the registry they read: loaded after the first content, or when a
// menu is asked for (#1101 category 12).

/** The surface's context menu at a point; a surface with no context rows closes it at once. */
export function SurfaceMenuAt<S extends SurfaceId>({
	id,
	ctx,
	dress,
	at,
	onClose,
}: {
	id: S;
	ctx: () => SurfaceCtx<S>;
	dress?: Partial<Record<ActionId, RowDress>>;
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
			entries={() => surfaceEntries(id, "context", ctx(), dress)}
			onClose={onClose}
		/>
	);
}

export interface SurfaceListProps<S extends SurfaceId> {
	id: S;
	ctx: SurfaceCtx<S>;
	dress?: Partial<Record<ActionId, RowDress>>;
	/** Starts each row's test id. */
	testId: string;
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
	/** Sections of other objects before this surface's rows: a thread before its run. */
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

/** The surface's `more` rows drawn on the page instead of in a menu: one Tab stop, arrows between rows. */
export function SurfaceRows<S extends SurfaceId>({
	id,
	ctx,
	dress,
	testId,
}: SurfaceListProps<S>) {
	useSyncExternalStore(subscribeAdmission, admissionVersion, admissionVersion);
	return (
		<Toolbar.Root
			orientation="vertical"
			aria-label={surfaceById(id)?.label ?? "Actions"}
			className="flex w-full flex-col"
		>
			{commandEntries(surfaceEntries(id, "more", ctx, dress)).map((entry) => {
				const e = { ...entry, ...liveRow(entry) };
				const row = `${testId}-${e.id}`;
				return (
					<Toolbar.Button
						key={e.id}
						// Not `disabled`: the row stays a stop, so its reason is reached by key.
						aria-disabled={e.disabled || undefined}
						aria-keyshortcuts={e.disabled ? undefined : ariaKeys(e.keys)}
						onClick={() => (e.disabled ? e.blocked?.() : e.onSelect())}
						className={cn(
							ROW,
							"w-full text-left text-text-1 outline-none hover:bg-surface-3 focus-visible:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-50",
						)}
						data-testid={row}
					>
						<MenuRow entry={e} testId={row} />
					</Toolbar.Button>
				);
			})}
		</Toolbar.Root>
	);
}
