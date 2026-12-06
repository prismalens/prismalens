// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const action = define.behaviour({
	id: "action",
	class: "action",
	label:
		"A write runs once per object at a time, shows pending everywhere, and a retry resumes",
	owner: { module: "src/components/kit/registry.ts", export: "runAction" },
	standard: ["packages/frontend/design/GUIDELINES.md"],
	rows: [
		"single",
		"latest",
		"every",
		"other-target",
		"busy-consumed",
		"checkpoint-resume",
		"checkpoint-cleared",
		"checkpoint-fresh-attempt",
		"refreshes",
		"investigate-once",
		"submit-once",
		"link-retry",
		"saved-status",
	],
	lint: "L12",
	keywords: [
		"write",
		"mutate",
		"submit",
		"pending",
		"double",
		"twice",
		"retry",
		"button",
		"action",
	],
});
