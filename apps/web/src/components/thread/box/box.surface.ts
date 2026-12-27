// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** One section of the details box: what its own row does, then the way to move and hide it without a mouse. */
export const threadBox = defineSurface({
	id: "thread.box",
	object: "details",
	label: "Show in details",
	menus: {
		context: [
			"details.openProject",
			"details.copyPath",
			"details.openUsage",
			"details.whatFills",
			"-",
			"details.moveUp",
			"details.moveDown",
			"-",
			"details.show.project",
			"details.show.context",
			"details.show.schedules",
			"details.show.scripts",
			"details.show.subagents",
			"-",
			"details.resetBox",
		],
		/** The box with every section hidden: what shows, and Reset. */
		more: [
			"details.show.project",
			"details.show.context",
			"details.show.schedules",
			"details.show.scripts",
			"details.show.subagents",
			"-",
			"details.resetBox",
		],
	},
	states: { default: "details-full", phone: "details-full" },
	marks: [],
	data: ["src/components/thread/box/box-prefs.ts#useBoxPrefs"],
	words: {},
	why: {
		line: "A person keeps the sections of the box they read, in the order they read them.",
		issue: 1176,
	},
	tests: ["src/components/thread/box/DetailsBox.test.tsx"],
});
