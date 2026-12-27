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
	boxBlock,
	boxBlocks,
} from "@/registry/closed/box-item";

const KEY = appearanceDetailsBox.store.path.slice("values.".length);

/** Only what differs from the default, so a section added later shows for everyone. */
interface Prefs {
	/** Every section in the person's order; empty is the default order. */
	order: readonly BoxBlockId[];
	hidden: readonly BoxBlockId[];
}
const NONE: Prefs = { order: [], hidden: [] };

const known = (v: unknown): BoxBlockId[] =>
	Array.isArray(v)
		? boxBlocks.members
				.filter((m) => v.includes(m))
				.sort((a, b) => v.indexOf(a) - v.indexOf(b))
		: [];

/** A stored layout, dropping what this version doesn't know; anything unreadable is the default. */
function parse(raw: string | null): Prefs {
	if (!raw) return NONE;
	try {
		const v = JSON.parse(raw) as { order?: unknown; hidden?: unknown } | null;
		return { order: known(v?.order), hidden: known(v?.hidden) };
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
const write = (next: Prefs) => writePersonSetting(KEY, JSON.stringify(next));

const orderOf = (p: Prefs): BoxBlockId[] => {
	const all = [
		...p.order,
		...boxBlocks.members.filter((b) => !p.order.includes(b)),
	];
	return [
		...all.filter((b) => !boxBlock(b).last),
		...boxBlocks.members.filter((b) => boxBlock(b).last),
	];
};

export function useBoxPrefs() {
	const p = useSyncExternalStore(onPersonSettings, get, () => NONE);
	return {
		order: orderOf(p),
		shows: (id: BoxBlockId) => !p.hidden.includes(id),
	};
}

/** Read when the menu draws, which stays open while the person ticks. */
export const boxPrefs = () => {
	const p = get();
	return {
		shows: (id: BoxBlockId) => !p.hidden.includes(id),
		changed: p.hidden.length + p.order.length > 0,
	};
};

export function toggleBoxBlock(id: BoxBlockId): void {
	const { hidden, order } = get();
	write({
		order,
		hidden: hidden.includes(id)
			? hidden.filter((h) => h !== id)
			: [...hidden, id],
	});
}

/** Puts a section where another stands, the ones between moving over. */
export function moveBoxBlock(id: BoxBlockId, to: BoxBlockId): void {
	if (id === to || boxBlock(id).last || boxBlock(to).last) return;
	const p = get();
	const now = orderOf(p);
	const next = now.filter((b) => b !== id);
	next.splice(now.indexOf(to), 0, id);
	write({
		...p,
		order: next.join() === boxBlocks.members.join() ? [] : next,
	});
}

export const resetBox = (): void => write(NONE);
