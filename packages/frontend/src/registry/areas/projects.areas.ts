// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const projects = define.area({
	id: "projects",
	label: "Projects: linking a repository and its threads",
	roots: [
		"packages/frontend/src/routes/_authenticated/projects",
		"packages/frontend/src/components/projects",
		"packages/api/src/modules/repositories",
	],
	data: [
		"repositories.get",
		"repositories.runBase",
		"repositories.startGit",
		"repositories.removal",
		"sources.gitAccess",
		"threads.list",
		"threads.asks",
	],
	// Rows other than an ask show only a dot by run status, no word.
	words: { status: ["question", "approval"] },
	why: {
		line: "A project's page holds its code, a composer on it and its last 50 threads; the Projects tab in Settings lists them.",
		issue: 1020,
	},
	tests: [
		"src/components/projects/ProjectPage.runbase.test.tsx",
		"src/components/projects/ProjectPage.terminal.test.tsx",
		"src/components/projects/ProjectList.test.tsx",
		"src/components/projects/CredentialPicker.test.tsx",
		"e2e/journeys/project-thread.spec.ts",
		"e2e/journeys/add-project.spec.ts",
	],
});
