// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A schedule's row: right-click, Shift+F10 and a long press list what its buttons do, and more. */
export const scheduleRow = defineSurface({
	id: "schedule.row",
	label: "Schedule actions",
	menus: {
		more: [
			"schedule.open",
			"schedule.runNow",
			"schedule.edit",
			"schedule.pause",
			"schedule.resume",
			"-",
			"schedule.copyLink",
			"schedule.delete",
		],
	},
	states: { default: "schedules-list", phone: "schedules-list" },
	marks: [],
});

/** A schedule's own page header: right-click, Shift+F10 and its ⋯ list these rows. */
export const scheduleHeader = defineSurface({
	id: "schedule.header",
	object: "schedule",
	label: "Schedule actions",
	menus: {
		context: [
			"schedule.runNow",
			"schedule.edit",
			"schedule.pause",
			"schedule.resume",
			"schedule.duplicate",
			"-",
			"schedule.copyLink",
			"schedule.delete",
		],
		more: ["schedule.duplicate", "-", "schedule.copyLink", "schedule.delete"],
	},
	states: { default: "schedule-sent", phone: "schedule-sent" },
	marks: [],
});
