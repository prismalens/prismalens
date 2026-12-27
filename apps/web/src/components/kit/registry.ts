// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type Collected, collect } from "@prismalens/wire/registry";
import type { LucideIcon } from "lucide-react";
import type { SettingDef } from "@/registry/kinds/setting";
import { entryModules, KINDS, type SettingId } from "@/registry/registry.gen";
import type {
	ActionCtx,
	ActionDef,
	ActionFacts,
	ActionId,
	Facts,
	SurfaceCtx,
	SurfaceDef,
	SurfaceId,
} from "./actions";
import { activeSurface } from "./active-surface";
import { admit, isPending, type Outcome, refreshReads } from "./admission";
import type { MenuEntry } from "./Menu";
import type { MenuItemEntry, RowDress } from "./menu-entries";
import { contextIds } from "./surface-menus";

/** The kernel's one collector over every kind's files; built on first use, since a module still loading in an import cycle has no exports yet. */
let built: Collected | null = null;
const registry = () => {
	if (built) return built;
	built = collect(KINDS, entryModules);
	if (import.meta.env.DEV)
		performance.measure("registry:collect", {
			start: performance.now() - built.ms,
			duration: built.ms,
		});
	return built;
};
const actions = () => registry().of("action") as ReadonlyMap<string, ActionDef>;
const surfaces = () =>
	registry().of("surface") as ReadonlyMap<string, SurfaceDef>;

export const allActions = (): ActionDef[] => Array.from(actions().values());
export const allSurfaces = (): SurfaceDef[] => Array.from(surfaces().values());
/**
 * One setting's registered words and anchor: a Settings row draws its label,
 * sentence and test id from here, so the row and search never disagree.
 */
export function settingOf(id: SettingId): SettingDef {
	const s = registry().of("setting").get(id) as SettingDef | undefined;
	if (!s) throw new Error(`setting "${id}" is not registered`);
	return s;
}

/** Every registered setting (`define.setting` in a `*.settings.ts`). */
export const allSettings = (): SettingDef[] =>
	Array.from(
		(registry().of("setting") as ReadonlyMap<string, SettingDef>).values(),
	);
export const duplicateIds = (): string[] => [...registry().dupes];
export const actionById = (id: string) => actions().get(id);
export const surfaceById = (id: string) => surfaces().get(id);

let keysOf: (id: ActionId) => string | undefined = () => undefined;
/** The shortcut registry tells the menus which keys run an action. */
export function setActionKeys(fn: (id: ActionId) => string | undefined) {
	keysOf = fn;
}

/** A label or icon given as a value or as a function of the object; icons are objects, not functions. */
function value<C, T>(v: T | ((ctx: C) => T), ctx: C): T {
	return typeof v === "function" ? (v as (ctx: C) => T)(ctx) : (v as T);
}

/** A context's typed facts; the only input `when` and `disabled` get. */
const factsOf = (ctx: unknown): Facts =>
	(ctx as { facts?: Facts } | null)?.facts ?? {};

/** One action as a menu row for this object, or null when its `when` fails. */
export function entryOf<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
	dress: RowDress = {},
): MenuItemEntry | null {
	const a = actionById(id) as ActionDef<Id> | undefined;
	const facts = factsOf(ctx) as ActionFacts<Id>;
	if (!a || (!dress.why && a.when && !a.when(facts))) return null;
	const off = dress.why ?? a.disabled?.(facts);
	const key = actionKey(id, ctx);
	const pending = isPending(key);
	const offWhy = typeof off === "string" ? off : undefined;
	return {
		// The row's id drops the object prefix, so test ids read `menu-archive`.
		id: id.slice(id.indexOf(".") + 1),
		label: dress.label ?? value<ActionCtx<Id>, string>(a.label, ctx),
		icon: value<ActionCtx<Id>, LucideIcon>(a.icon, ctx),
		danger: a.destructive,
		disabled: !!off || pending,
		why: pending ? "Running" : offWhy,
		pendingKey: key,
		idle: { disabled: !!off, why: offWhy },
		checked: a.checked?.(ctx),
		staysOpen: a.staysOpen,
		...(a.items ? { items: a.items(ctx) } : {}),
		note: dress.note,
		blocked: dress.blocked,
		keys: keysOf(id),
		pending: pending || undefined,
		onSelect: dress.run ?? (() => void runAction(id, ctx)),
	};
}

/** A surface's menu as rows; `-` in the list is a separator. */
export function surfaceEntries<S extends SurfaceId>(
	id: S,
	menu: "context" | "more",
	ctx: SurfaceCtx<S>,
	dress: Partial<Record<ActionId, RowDress>> = {},
): MenuEntry[] {
	const s = surfaceById(id);
	const ids = menu === "context" ? contextIds(s) : (s?.menus.more ?? []);
	return ids.flatMap((a, i): MenuEntry[] => {
		if (a === "-") return [{ id: `sep-${i}`, separator: true }];
		const e = entryOf(a as ActionId, ctx as never, dress[a as ActionId]);
		return e ? [e] : [];
	});
}

/** The admission key: an action and the object it writes to. */
export function actionKey<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
): string {
	const a = actionById(id) as ActionDef<Id> | undefined;
	return a?.target ? `${id}|${a.target(ctx)}` : id;
}

/**
 * Every entry point's one path (menu, palette, shortcut, button, form submit): null when the
 * action can't run here, else the run's settled outcome. A second activation on a pending
 * `single` target resolves as `busy` and sends nothing.
 */
export function dispatchAction<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
): Promise<Outcome | { status: "busy" }> | null {
	const a = actionById(id) as ActionDef<Id> | undefined;
	const facts = factsOf(ctx) as ActionFacts<Id>;
	if (!a || (a.when && !a.when(facts)) || a.disabled?.(facts)) return null;
	const admitted = admit(
		actionKey(id, ctx),
		a.concurrency ?? "single",
		async (io) => {
			const value = await a.run(ctx, io);
			if (a.refreshes) await refreshReads(a.refreshes(ctx));
			return value;
		},
		{ checkpoints: !!a.steps?.length },
	);
	return admitted ?? Promise.resolve({ status: "busy" as const });
}

/**
 * Runs an action by id, as a shortcut, the palette or a `?act=` link does. True when it ran or
 * its target is already running it (the activation is consumed); false when it can't run here.
 * A failure nobody awaits is reported, never swallowed.
 */
export function runAction<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
): boolean {
	const p = dispatchAction(id, ctx);
	if (!p) return false;
	void p.then((o) => {
		if (o.status === "failed") reportError(o.error);
	});
	return true;
}

/**
 * Admits a write under an action's key for one target, from an entry point whose payload and
 * readiness rules are its own (a list row's primary button, a run strip's Retry): it shares the
 * action's admission, so it and every other entry on that target send one request at a time.
 */
export function runOnTarget(
	id: ActionId,
	target: string,
	run: () => unknown,
): Promise<Outcome | { status: "busy" }> {
	const a = actionById(id);
	return (
		admit(`${id}|${target}`, a?.concurrency ?? "single", run) ??
		Promise.resolve({ status: "busy" as const })
	);
}

/** True while this action's run on this target is in flight. */
export function actionPending<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
): boolean {
	return isPending(actionKey(id, ctx));
}

/** The surface the user last focused or right-clicked: the palette lists its actions. */
export {
	activeSurface,
	onActiveSurface,
	setActiveSurface,
} from "./active-surface";

/** Every action the focused surface offers, for the palette. */
export function activeEntries(): MenuEntry[] {
	const active = activeSurface();
	if (!active) return [];
	const s = surfaceById(active.id);
	if (!s) return [];
	const ctx = active.ctx();
	const ids = new Set([...(s.menus.more ?? []), ...(s.menus.context ?? [])]);
	ids.delete("-");
	return Array.from(ids).flatMap((a) => {
		const e = entryOf(a as ActionId, ctx as never);
		return e ? [e] : [];
	});
}
