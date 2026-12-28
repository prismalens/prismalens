// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const schedules = define.area({
	id: "schedules",
	label: "Schedules and their runs",
	roots: [
		"apps/web/src/routes/_authenticated/schedules",
		"apps/web/src/components/schedules",
		"apps/runtime/src/automation/schedules",
		"apps/runtime/src/automation/cron",
	],
	data: [
		"schedules.list",
		"schedules.messages",
		"schedules.runNow",
		"schedules.setEnabled",
		"schedules.moveThreadSchedule",
		"schedules.updateThreadSchedule",
		"schedules.removeThreadSchedule",
		"threads.runCron",
		"threads.updateCron",
		"threads.cronMessages",
	],
	words: { status: [], marks: [] },
	why: {
		line: "A schedule sends a message at its times, to a new thread or to one thread; the messages that still exist are its history.",
		issue: 979,
	},
	tests: [
		"src/components/schedules/SchedulesSection.test.tsx",
		"src/components/schedules/scheduled.test.ts",
		"src/routes/_authenticated/schedules/$id.test.tsx",
		"e2e/journeys/schedules.spec.ts",
	],
});
