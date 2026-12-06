// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const permissionsPermissionLevels = define.setting({
	id: "permissions.permissionLevels",
	page: "permissions",
	anchor: "permissions-ladder",
	label: "Permission levels",
	sentence:
		"Lowest first. What each agent enforced comes from its own runs here.",
	also: "permission sandbox access ladder approve ask always auto-accept edits auto full access",
});

export const permissionsDefaultPermissionPerAgent = define.setting({
	id: "permissions.defaultPermissionPerAgent",
	page: "permissions",
	anchor: "permissions-agents",
	label: "Default permission per agent",
	sentence:
		"New threads start at this level. Change a thread’s level in its message box. Always allow lets the agent decide which future requests your approval covers. The approval can also cover requests in later sessions.",
	also: "permission access full access",
});

export const permissionsWhenAnAlertRunAsks = define.setting({
	id: "permissions.whenAnAlertRunAsks",
	page: "permissions",
	anchor: "harness-alert-asks-row",
	label: "When an alert run asks",
	sentence:
		"Decide for me refuses at once; Wait for me holds the run and notifies you. Schedules choose their own.",
	also: "permission ask policy approval",
});

export const permissionsKeepTheGithubToken = define.setting({
	id: "permissions.keepTheGithubToken",
	page: "permissions",
	anchor: "harness-unattended-github-row",
	label: "Keep the GitHub token",
	sentence: "Whether alert and schedule runs can push and comment as you.",
	also: "permission git token",
});
