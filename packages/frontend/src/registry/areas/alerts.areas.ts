// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const alerts = define.area({
	id: "alerts",
	label: "Alerts list and statistics",
	roots: [
		"packages/frontend/src/routes/_authenticated/alerts",
		"packages/frontend/src/components/alerts",
		"packages/api/src/modules/alerts",
	],
});
