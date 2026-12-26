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
		"schedules.messages",
		"schedules.runNow",
		"schedules.setEnabled",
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
