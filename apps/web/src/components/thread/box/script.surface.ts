// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A project's script in the details box. */
export const threadScript = defineSurface({
	id: "thread.script",
	object: "details",
	label: "Script actions",
	menus: {
		context: [
			"details.runScript",
			"details.openScript",
			"details.stopScript",
			"-",
			"details.quoteScript",
			"details.copyScript",
			"-",
			"details.editScript",
			"details.removeScript",
		],
	},
	states: { default: "details-scripts", phone: "details-scripts" },
	marks: [],
	data: [],
	words: {},
	why: {
		line: "A project's own command runs from the thread that needs it, and only a person's press runs it.",
		issue: 1176,
	},
	tests: ["src/components/thread/box/BoxScripts.test.tsx"],
});
