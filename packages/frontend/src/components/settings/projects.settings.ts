// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const projectsList = define.setting({
	id: "projects.list",
	page: "projects",
	group: "Projects",
	label: "Projects",
	sentence: "Where your code lives: folders and git URLs, with Add project.",
	also: "repository repo folder git add project code",
	nav: true,
});

export const triggersList = define.setting({
	id: "triggers.list",
	page: "triggers",
	group: "Triggers",
	label: "Triggers",
	sentence: "Schedule prompts to run automatically.",
	also: "automation schedule cron",
	nav: true,
});
