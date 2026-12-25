// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import { appearanceDetailsBox } from "@/components/settings/appearance.settings";
import {
	onPersonSettings,
	readPersonSetting,
	writePersonSetting,
} from "@/lib/person-settings";
import {
	type BoxBlockId,
	type BoxItemId,
	boxBlocks,
	boxItems,
} from "@/registry/closed/box-item";

const KEY = appearanceDetailsBox.store.path.slice("values.".length);

/** Only what differs from the default, so a row added later shows for everyone. */
interface Prefs {
	/** Every block in the person's order; empty is the default order. */
	order: readonly BoxBlockId[];
	/** Rows whose default a person turned over. */
	flipped: readonly BoxItemId[];
}
const NONE: Prefs = { order: [], flipped: [] };

const known = <T extends string>(v: unknown, members: readonly T[]): T[] =>
	Array.isArray(v)
		? members
				.filter((m) => v.includes(m))
				.sort((a, b) => v.indexOf(a) - v.indexOf(b))
		: [];

/** A stored layout, dropping what this version doesn't know; anything unreadable is the default. */
function parse(raw: string | null): Prefs {
	if (!raw) return NONE;
	try {
		const v = JSON.parse(raw) as { order?: unknown; flipped?: unknown } | null;
		return {
			order: known(v?.order, boxBlocks.members),
			flipped: known(v?.flipped, boxItems.members),
		};
	} catch {
		return NONE;
	}
}

let raw: string | null = null;
let current = NONE;
function get(): Prefs {
	const now = readPersonSetting(KEY);
	if (now !== raw) {
		raw = now;
		current = parse(now);
	}
	return current;
}

/** What the last change replaced, so one press brings it back. */
let before: Prefs | null = null;
function write(next: Prefs) {
	before = get();
	writePersonSetting(KEY, JSON.stringify(next));
}

const orderOf = (p: Prefs): BoxBlockId[] => [
	...p.order,
	...boxBlocks.members.filter((b) => !p.order.includes(b)),
];
const showsIn = (p: Prefs, id: BoxItemId) =>
	p.flipped.includes(id) === "off" in boxItems.get(id);

export function useBoxPrefs() {
	const p = useSyncExternalStore(onPersonSettings, get, () => NONE);
	return { order: orderOf(p), shows: (id: BoxItemId) => showsIn(p, id) };
}

/** Read when the chooser draws, which stays open while the person ticks. */
export const boxPrefs = () => ({
	shows: (id: BoxItemId) => showsIn(get(), id),
	changed: get().flipped.length + get().order.length > 0,
	canUndo: before !== null,
});

export function toggleBoxItem(id: BoxItemId): void {
	const { flipped, order } = get();
	write({
		order,
		flipped: flipped.includes(id)
			? flipped.filter((f) => f !== id)
			: [...flipped, id],
	});
}

/** Puts a block where another stands, the ones between moving over. */
export function moveBoxBlock(id: BoxBlockId, to: BoxBlockId): void {
	const p = get();
	const now = orderOf(p);
	const at = now.indexOf(to);
	if (id === to) return;
	const next = now.filter((b) => b !== id);
	next.splice(at, 0, id);
	write({
		...p,
		order: next.join() === boxBlocks.members.join() ? [] : next,
	});
}

export function undoBox(): void {
	if (!before) return;
	const to = before;
	write(to);
	before = null;
}

export const resetBox = (): void => write(NONE);
