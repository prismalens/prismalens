// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const onboarding = define.area({
	id: "onboarding",
	label: "First run: welcome, pairing and setup",
	roots: [
		"packages/frontend/src/routes/welcome.tsx",
		"packages/frontend/src/routes/pair.tsx",
		"packages/frontend/src/components/welcome",
	],
	data: [
		"operator.whoami",
		"projectImport.importAvailable",
		"projectImport.scanImport",
		"projectImport.commitImport",
		"projectImport.dismissImport",
		"pairing.redeem",
	],
	words: {},
	why: {
		line: "A fresh host opens on Welcome to add the projects its agents already know; any other browser pairs through a one-time link first.",
		issue: 1239,
	},
	tests: [
		"src/components/welcome/Welcome.test.tsx",
		"src/components/projects/ImportProjects.test.tsx",
		"src/routes/_authenticated.gate.test.ts",
		"src/routes/pair.test.ts",
		"e2e/journeys/first-run.spec.ts",
	],
});
