// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { DockviewApi, SerializedDockview } from "dockview-react";
import type { DockNode, DockPlaces, PanelLayout } from "./panel-layout";

type Grid = SerializedDockview["grid"]["root"];

/** The one body and the one tab every panel draws; what is in them comes from the tab's record. */
export const PANEL = { component: "body", tabComponent: "tab" } as const;

const panelOf = (id: string) => ({
	id,
	contentComponent: PANEL.component,
	tabComponent: PANEL.tabComponent,
	title: id,
	// A hidden body keeps its place in the document, and so its scroll.
	renderer: "always" as const,
});

/** A saved layout as the dock reads it, its panels rebuilt from `tabs`; `shown` becomes the active one. */
export function dockOf(
	layout: PanelLayout,
	shown?: string | null,
): SerializedDockview | null {
	if (!layout.dock) return null;
	let n = 0;
	let active: string | undefined;
	const node = (d: DockNode): Grid => {
		if ("split" in d)
			return { type: "branch", size: d.size, data: d.split.map(node) };
		const id = String(++n);
		const has = !!shown && d.tabs.includes(shown);
		if (has) active = id;
		return {
			type: "leaf",
			size: d.size,
			data: { id, views: d.tabs, activeView: has ? shown : d.shown },
		};
	};
	const { root, across, width, height } = layout.dock;
	const grid = node(root);
	return {
		grid: {
			// The library's outermost level is always a split.
			root:
				grid.type === "branch"
					? grid
					: { type: "branch", size: across ? height : width, data: [grid] },
			width,
			height,
			orientation: (across
				? "HORIZONTAL"
				: "VERTICAL") as SerializedDockview["grid"]["orientation"],
		},
		panels: Object.fromEntries(layout.tabs.map((t) => [t.id, panelOf(t.id)])),
		activeGroup: active ?? "1",
	};
}

/** Where the dock's tabs sit now; an expanded group and the library's own tab records are left out. */
export function placesOf(api: DockviewApi): DockPlaces | null {
	const { grid } = api.toJSON();
	const node = (g: Grid): DockNode | null => {
		const size = g.size ?? 1;
		if (Array.isArray(g.data)) {
			const split = g.data.flatMap((c) => node(c) ?? []);
			return split.length ? { size, split } : null;
		}
		const { views, activeView } = g.data;
		const first = views[0];
		return first === undefined
			? null
			: { size, tabs: [...views], shown: activeView ?? first };
	};
	const root = node(grid.root);
	return root && grid.width > 0 && grid.height > 0
		? {
				across: String(grid.orientation) === "HORIZONTAL",
				width: grid.width,
				height: grid.height,
				root,
			}
		: null;
}
