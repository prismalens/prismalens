// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { useSyncExternalStore } from "react";

// A group is a named set of threads and nothing more: no thread owns it, and any may join or leave.
// It is kept apart from who started a thread, which decides what two agents may read and send.
const KEY = "f2groups";
export interface Group {
	id: string;
	name: string;
	/** The group it stands in, to any depth. */
	up?: string | null;
	/** A name from the icon set, or an emoji. */
	icon?: string | undefined;
	color?: string | undefined;
}
interface Groups {
	groups: readonly Group[];
	/** The group each thread is in; one at most. */
	of: Readonly<Record<string, string>>;
	/** Threads the person put in an order, by group; a group without one sorts by activity. */
	rank?: Readonly<Record<string, readonly string[]>>;
}
const NONE: Groups = { groups: [], of: {} };
const read = (): Groups | null => {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? "null");
	} catch {
		return null;
	}
};
let held: Groups | null = typeof localStorage === "undefined" ? null : read();
const tell = new Set<() => void>();
const changed = () => {
	for (const f of tell) f();
};
if (typeof window !== "undefined")
	window.addEventListener("storage", (e) => {
		if (e.key !== KEY) return;
		held = read();
		changed();
	});
const write = (change: Partial<Groups>) => {
	const next = { ...groupsNow(), ...change };
	held = next;
	localStorage.setItem(KEY, JSON.stringify(next));
	changed();
};

export const groupsNow = (): Groups => held ?? NONE;
export const useGroups = () =>
	useSyncExternalStore(
		(f) => {
			tell.add(f);
			return () => tell.delete(f);
		},
		groupsNow,
		() => NONE,
	);
export const useStarting = () =>
	useSyncExternalStore(
		(f) => {
			tell.add(f);
			return () => tell.delete(f);
		},
		() => starting?.group ?? null,
		() => null,
	);
export const groupOf = (id: string): string | null => groupsNow().of[id] ?? null;
/** Puts threads in a group, or in none. */
export const setGroup = (ids: readonly string[], to: string | null) => {
	const { groups, of } = groupsNow();
	const next = { ...of };
	for (const id of ids) {
		if (to) next[id] = to;
		else delete next[id];
	}
	write({ groups, of: next });
};
export const addGroup = (name: string, up: string | null = null): string => {
	const { groups, of } = groupsNow();
	const id = `g${Date.now().toString(36)}`;
	write({ groups: [{ id, name, up }, ...groups], of });
	return id;
};
/** From the outermost group to this one. */
export const pathOf = (id: string): Group[] => {
	const { groups } = groupsNow();
	const path: Group[] = [];
	for (let g = groups.find((x) => x.id === id); g && !path.includes(g); g = groups.find((x) => x.id === g?.up)) path.unshift(g);
	return path;
};
/** Puts a group in another, or in none; never inside itself. */
export const moveGroup = (id: string, up: string | null) => {
	if (up && pathOf(up).some((g) => g.id === id)) return;
	const { groups, of } = groupsNow();
	write({ groups: groups.map((g) => (g.id === id ? { ...g, up } : g)), of });
};
export const editGroup = (id: string, change: Partial<Omit<Group, "id">>) => write({ groups: groupsNow().groups.map((g) => (g.id === id ? { ...g, ...change } : g)) });
/** Puts a group before or after another, on that one's level. */
export const orderGroup = (id: string, by: string, after: boolean) => {
	const { groups } = groupsNow();
	const it = groups.find((g) => g.id === id);
	const to = groups.find((g) => g.id === by);
	if (!it || !to || id === by || pathOf(by).some((g) => g.id === id)) return;
	const rest = groups.filter((g) => g.id !== id);
	rest.splice(rest.indexOf(to) + (after ? 1 : 0), 0, { ...it, up: to.up ?? null });
	write({ groups: rest });
};
/** The group just before (-1) or after (1) this one on its level. */
export const besideGroup = (id: string, step: -1 | 1): string | undefined => {
	const { groups } = groupsNow();
	const up = groups.find((g) => g.id === id)?.up ?? null;
	const level = groups.filter((g) => (g.up ?? null) === up);
	return level[level.findIndex((g) => g.id === id) + step]?.id;
};
/** The order of a group's threads as the person left it; null goes back to sorting by activity. */
export const rankThreads = (key: string, ids: readonly string[] | null) => {
	const { [key]: _, ...rank } = groupsNow().rank ?? {};
	write({ rank: ids ? { ...rank, [key]: ids } : rank });
};
let starting: { group: string; known: ReadonlySet<string> } | null = null;
/** The next thread the person starts joins this group. */
export const startIn = (group: string | null, known: readonly string[] = []) => {
	starting = group ? { group, known: new Set(known) } : null;
	changed();
};
/** Called with the open thread: a new one joins the group it was started from. */
export const joinStarted = (id: string) => {
	if (!starting) return;
	const { group, known } = starting;
	startIn(null);
	if (!known.has(id)) setGroup([id], group);
};
/** The heading goes; what it held moves up one level. Returns what brings it back. */
export const removeGroup = (id: string) => {
	const was = groupsNow();
	const up = was.groups.find((g) => g.id === id)?.up ?? null;
	write({ groups: was.groups.filter((g) => g.id !== id).map((g) => (g.up === id ? { ...g, up } : g)), of: Object.fromEntries(Object.entries(was.of).flatMap(([t, g]) => (g !== id ? [[t, g]] : up ? [[t, up]] : []))) });
	return () => write(was);
};

/** Trial data only: first groups, from threads whose agents started each other, named for the work. */
const NAMES: Record<string, string> = { "Checkout 502s after deploy": "Checkout outage", "Flaky test in payments": "Payments tests", "Nightly dependency upgrade": "Dependencies", "Release notes draft": "Next release", "Bisect the deploy": "Find the bad deploy", "Run the suite 50 times": "Repeat runs", "Plan the Postgres upgrade": "Postgres upgrade" };
export const seedGroups = (all: readonly Pick<ThreadRow, "id" | "title" | "startedBy">[]) => {
	if (held || all.length === 0) return;
	const byId = new Map(all.map((t) => [t.id, t]));
	const over = (t: (typeof all)[number]) => (t.startedBy?.via === "agent" && byId.has(t.startedBy.id) ? t.startedBy.id : null);
	const starts = new Set(all.map(over).filter((x): x is string => !!x));
	const nameOf = (id: string) => { const title = byId.get(id)?.title ?? "New group"; return NAMES[title] ?? (title.replace(/\s*\(.*\)\s*/g, "").split(":")[0] || title); };
	write({
		groups: [...starts].map((id) => ({ id, name: nameOf(id), up: over(byId.get(id) as (typeof all)[number]) })),
		of: Object.fromEntries(all.flatMap((t) => { const g = starts.has(t.id) ? t.id : over(t); return g ? [[t.id, g]] : []; })),
	});
};
