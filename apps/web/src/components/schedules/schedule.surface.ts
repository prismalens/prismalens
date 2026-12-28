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
	data: [
		"schedules.list",
		"schedules.runNow",
		"schedules.setEnabled",
		"schedules.moveThreadSchedule",
		"threads.runCron",
		"threads.updateCron",
	],
	words: { status: [], marks: [] },
	why: {
		line: "A schedule of either kind as a row: its message, how often, its agent or thread, and what holds it.",
		issue: 1101,
	},
	tests: [
		"src/components/schedules/SchedulesSection.test.tsx",
		"src/components/schedules/scheduled.test.ts",
		"e2e/journeys/schedules.spec.ts",
	],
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
	data: [
		"schedules.list",
		"schedules.messages",
		"schedules.runNow",
		"schedules.setEnabled",
		"schedules.remove",
		"schedules.moveThreadSchedule",
		"schedules.updateThreadSchedule",
		"schedules.removeThreadSchedule",
		"threads.cronMessages",
		"threads.runCron",
		"threads.updateCron",
		"threads.deleteCron",
	],
	words: { status: [], marks: [] },
	why: {
		line: "A schedule's page: what it sends where and when, what holds it, and the messages it sent that still exist.",
		issue: 979,
	},
	tests: [
		"src/routes/_authenticated/schedules/$id.test.tsx",
		"e2e/journeys/schedules.spec.ts",
	],
});
