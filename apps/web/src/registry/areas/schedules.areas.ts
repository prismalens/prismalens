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
});
