// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const projects = define.area({
	id: "projects",
	label: "Projects: linking a repository and its settings",
	roots: [
		"apps/web/src/routes/_authenticated/projects",
		"apps/web/src/components/projects",
		"apps/runtime/src/projects/repositories",
	],
});
