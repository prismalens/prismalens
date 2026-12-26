// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	FolderGit2,
	House,
	type LucideIcon,
	SlidersHorizontal,
	Zap,
} from "lucide-react";

export type PlaceId =
	"home" | "threads" | "automation" | "projects" | "settings";

export interface Place {
	id: PlaceId;
	label: string;
	icon: LucideIcon;
	to: "/new" | "/threads" | "/settings";
	/** A Settings page's tab: Projects and Schedules are Settings pages. */
	search?: { tab: "projects" | "triggers" };
	/** Its go key, always with a modifier: a bare letter types into the message box (#1101). */
	keys?: string;
	/** What the place holds, on the door's hover: the nav says what starts threads and where code lives. */
	hint?: string;
	/** Other words Search finds it by, such as a name it used to have. */
	also?: string;
}

/** The one list of places (#1020): the sidebar doors, the palette, go keys and the shortcut sheet read it. */
export const PLACES: readonly Place[] = [
	{ id: "home", label: "Home", icon: House, to: "/new", keys: "Alt+H" },
	{
		id: "automation",
		label: "Schedules",
		icon: Zap,
		to: "/settings",
		search: { tab: "triggers" },
		hint: "Messages sent by themselves",
		also: "automation triggers",
	},
	{
		id: "projects",
		label: "Projects",
		icon: FolderGit2,
		to: "/settings",
		search: { tab: "projects" },
		hint: "Where your code lives",
		also: "repositories folders",
	},
	{
		id: "settings",
		label: "Settings",
		icon: SlidersHorizontal,
		to: "/settings",
		keys: "Alt+,",
	},
];

export const placeOf = (id: PlaceId): Place => {
	const place = PLACES.find((p) => p.id === id);
	if (!place) throw new Error(`No place ${id}`);
	return place;
};

/** The go keys, from the one places list. Rendered by the `?` sheet too. */
export const GO_SHORTCUTS = PLACES.flatMap((p) =>
	p.keys ? [{ id: p.id, keys: p.keys, to: p.to, label: p.label }] : [],
);

/** A go key as key caps, for a hint or a palette row. */
export const goCaps = (keys: string | undefined) => keys?.split("+");
