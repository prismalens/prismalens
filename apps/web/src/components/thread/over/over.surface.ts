// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/**
 * The line over the message box: what goes on beside the conversation.
 * Each part has a place of its own in room that is always kept, so one coming or going moves nothing.
 */
export const threadOver = defineSurface({
	id: "thread.over",
	object: "details",
	label: "What goes on beside the conversation",
	menus: {
		context: [
			"details.showWatches",
			"details.unwatchAll",
			"details.showPlan",
			"details.copyPlan",
		],
	},
	states: {
		default: "over-all",
		phone: "over-all",
	},
	marks: [],
});
