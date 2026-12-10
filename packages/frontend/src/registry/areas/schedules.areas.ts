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
});
