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
});
