// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const oneOperation = define.behaviour({
	id: "one-operation",
	class: "action",
	label: "The button and tool call the same Git operation",
	owner: {
		module: "../api/src/modules/threads/git-actions.service.ts",
		export: "GitActionsService",
	},
	standard: ["scripts/git-actions-guards.test.mjs"],
	rows: ["shared"],
	keywords: ["git", "one-operation", "shared"],
});
