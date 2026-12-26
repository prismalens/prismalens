// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const schedules = define.area({
	id: "schedules",
	label: "Schedules and their runs",
	roots: [
		"packages/frontend/src/routes/_authenticated/schedules",
		"packages/frontend/src/components/schedules",
		"packages/api/src/modules/schedules",
		"packages/api/src/modules/cron",
	],
	data: [
		"schedules.list",
		"schedules.get",
		"schedules.runNow",
		"schedules.setEnabled",
		"threads.runCron",
		"threads.updateCron",
		"threads.statuses",
		"threads.asks",
	],
	words: {
		status: [
			"working",
			"waiting",
			"approval",
			"question",
			"limited",
			"blocked",
			"failed",
			"stopped",
			"done",
			"idle",
		],
		marks: ["status"],
	},
	why: {
		line: "The host runs a saved prompt on a timetable and every device reads each slot it decided, linked to its run.",
		issue: 979,
	},
	tests: [
		"src/components/schedules/SchedulesSection.test.tsx",
		"src/components/schedules/scheduled.test.ts",
		"src/components/schedules/tick-copy.test.ts",
		"src/routes/_authenticated/schedules/$id.test.tsx",
		"e2e/journeys/schedules.spec.ts",
	],
});
