// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const exhaustFirst = define.behaviour({
	id: "exhaust-first",
	class: "intent",
	label: "Try available sign-ins before asking for write access",
	owner: {
		module: "../api/src/modules/integrations/git-credential.service.ts",
		export: "GitCredentialService",
	},
	standard: ["scripts/git-actions-guards.test.mjs"],
	rows: ["ladder"],
	keywords: ["git", "exhaust-first", "ladder"],
});
