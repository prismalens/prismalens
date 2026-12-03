// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const projectsList = define.setting({
	id: "projects.list",
	page: "projects",
	label: "Projects",
	sentence: "Where your code lives: folders and git URLs, with Add project.",
	also: "repository repo folder git add project services code",
});

export const triggersList = define.setting({
	id: "triggers.list",
	page: "triggers",
	label: "Triggers",
	sentence: "What starts threads: schedules, webhooks and alerts.",
	also: "automation schedule webhook alert cron",
});
