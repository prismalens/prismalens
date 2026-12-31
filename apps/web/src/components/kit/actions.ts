// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/wire/config/harness";
import type { QueryKey } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import type { Part, ScreenFacts } from "@/registry/kinds/schema";
import type {
	ActionObjects as GeneratedActionObjects,
	ObjectContexts as GeneratedObjectContexts,
	ObjectStates as GeneratedObjectStates,
	SurfaceObjects as GeneratedSurfaceObjects,
} from "@/registry/registry.gen";
import type { Concurrency, RunIo } from "./admission";
import type { MarkId } from "./marks";
import type { MenuEntry } from "./menu-entries";

export { defineObject } from "@prismalens/wire/registry";

/**
 * The surface and action registry (#1125): an action is declared once by id in a
 * `*.actions.ts`, a surface places ids into its menus in a `*.surface.ts`, and the
 * menus, the palette and the shortcuts all run it by id. The id maps below are
 * generated from those files (`pnpm registry gen`); an object's context and states
 * come from its `defineObject` export, so no id is ever written twice.
 */

/** Object kind → the context its actions run with, e.g. `thread: ThreadCtx`. */
export type ObjectContexts = GeneratedObjectContexts;
/** Action id → its object kind, e.g. `"thread.archive": "thread"`. */
export type ActionObjects = GeneratedActionObjects;
/** Surface id → the object kind it shows, e.g. `"thread.row": "thread"`. */
export type SurfaceObjects = GeneratedSurfaceObjects;

/** Object kind → the yes/no states its actions may test, e.g. `thread: "running" | "pinned"`. */
export type ObjectStates = GeneratedObjectStates;
/** What an integration can do, e.g. a code host's `rerunJob` (#1122). */
// biome-ignore lint/suspicious/noEmptyInterface: widened by declaration merging.
export interface IntegrationCapabilities {}

/**
 * The only things a `when` or `disabled` may read: typed facts, never a string
 * check inside a component. A context carries them as `facts`.
 */
export interface Facts<State extends string = string> {
	access?: AccessLevel;
	can?: { readonly [C in keyof IntegrationCapabilities]?: boolean };
	is?: { readonly [S in State]?: boolean };
}

export type ObjectKind = keyof ObjectContexts & string;
export type ActionId = keyof ActionObjects & string;
export type SurfaceId = keyof SurfaceObjects & string;

type CtxOf<K> = K extends ObjectKind ? ObjectContexts[K] : never;
type StatesOf<K> = K extends keyof ObjectStates
	? ObjectStates[K] & string
	: never;
export type ActionFacts<Id extends ActionId> = Facts<
	StatesOf<ActionObjects[Id]>
>;
export type ActionCtx<Id extends ActionId> = CtxOf<ActionObjects[Id]>;
export type SurfaceCtx<Id extends SurfaceId> = CtxOf<SurfaceObjects[Id]>;

/** The action ids a surface may place: those declared for its object kind. */
export type ActionsOf<S extends SurfaceId> = {
	[A in ActionId]: ActionObjects[A] extends SurfaceObjects[S] ? A : never;
}[ActionId];

type Of<Ctx, T> = T | ((ctx: Ctx) => T);

/** Where a key shows on the keyboard sheet and in Settings → Keyboard shortcuts. */
export type ShortcutGroup = "App" | "Go to" | "Thread" | "Message box";

/** The key that runs an action: its default combo, and how the sheet lists it. */
export interface ActionKeys {
	/** `Mod+K`, `Alt+Shift+P`, `F2`; Mod is Ctrl, or Cmd on a Mac. Empty: none until the person sets one. */
	combo: string;
	/** The sheet's words for it, e.g. "Rename the focused thread". */
	label: string;
	group: ShortcutGroup;
	/** Fires in a focused text field on a Mac too, where Option+letter otherwise types its character (#1101). */
	inField?: boolean;
}

export interface ActionDef<Id extends ActionId = ActionId> {
	readonly kind: "action";
	executor?: "app" | "agent";
	id: Id;
	label: Of<ActionCtx<Id>, string>;
	icon: Of<ActionCtx<Id>, LucideIcon>;
	/** Drawn last, behind a separator, in the danger colour. */
	destructive?: boolean;
	/** The key that runs it on its focused surface (or app-wide for `app.*`). */
	keys?: ActionKeys;
	/** Listed only when this holds for the object's facts. */
	when?: (facts: ActionFacts<Id>) => boolean;
	/** Listed but not runnable; a string says why. */
	disabled?: (facts: ActionFacts<Id>) => boolean | string;
	/** A choice that is on: a tick at the menu row's end. */
	checked?: (ctx: ActionCtx<Id>) => boolean;
	/** Its menu stays when it runs, for a choice among several. */
	staysOpen?: boolean;
	/** Its choices, as a submenu; the row itself then runs nothing. */
	items?: (ctx: ActionCtx<Id>) => MenuEntry[];
	/**
	 * Returns the write's Promise so the dispatcher holds admission until it settles;
	 * `io.step` keeps a declared step's result across a failed attempt.
	 */
	run: (ctx: ActionCtx<Id>, io?: RunIo) => unknown;
	/** The object it writes to: one run per action and target is admitted at a time. */
	target?: (ctx: ActionCtx<Id>) => string;
	/** `single` (default): a second activation on a pending target sends nothing. */
	concurrency?: Concurrency;
	/** Steps whose results a retry keeps, e.g. `[{ id: "create", keep: "repositoryId" }, { id: "link" }]`. */
	steps?: readonly { id: string; keep?: string }[];
	/** Reads a success refreshes before the run counts as settled, so pending covers them. */
	refreshes?: (ctx: ActionCtx<Id>) => readonly QueryKey[];
	/** Run from its own form's submit, not placed in a surface's menu. */
	placement?: "form";
}

export interface SurfaceDef<Id extends SurfaceId = SurfaceId>
	extends ScreenFacts {
	readonly kind: "surface";
	id: Id;
	/** The object it shows, when its id's first part names something else (`diff.file` shows a `diffFile`). */
	object?: string;
	/** The accessible name of its menus, e.g. "Thread actions". */
	label: string;
	menus: {
		/** Right-click, Shift+F10, the Menu key and a long press. */
		context?: readonly (ActionsOf<Id> | "-")[];
		/** The visible ⋯ menu. */
		more?: readonly (ActionsOf<Id> | "-")[];
	};
	/** Named states → the gallery ids that draw them (`data-kit-state` or section ids under `design/`). */
	states: { readonly default: string; readonly phone: string } & Readonly<
		Record<string, string>
	>;
	/** The metadata marks it shows, from `kit/marks.ts`. */
	marks: readonly MarkId[];
	/** Its parts, each with its states and the ways in; `CaseOf` types the gallery from them. */
	parts?: Readonly<Record<string, Part>>;
	/** What it does not show, and where that stands instead, so it is not added back. */
	leftOut?: Readonly<Record<string, string>>;
}

export function defineAction<Id extends ActionId>(
	def: Omit<ActionDef<Id>, "kind">,
): ActionDef<Id> {
	return { kind: "action", ...def };
}

/** The gallery cases a surface's parts name. */
export type CaseOf<S extends { parts: Readonly<Record<string, Part>> }> = {
	[P in keyof S["parts"]]: S["parts"][P]["states"][keyof S["parts"][P]["states"]];
}[keyof S["parts"]];

export function defineSurface<
	Id extends SurfaceId,
	const P extends Readonly<Record<string, Part>> = Record<never, Part>,
>(
	def: Omit<SurfaceDef<Id>, "kind" | "parts"> & { parts?: P },
): SurfaceDef<Id> & { parts: P } {
	return { kind: "surface", parts: {} as P, ...def };
}
