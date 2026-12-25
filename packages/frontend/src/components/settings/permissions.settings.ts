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
	nav: true,
});

export const permissionsDefaultPermissionPerAgent = define.setting({
	id: "permissions.defaultPermissionPerAgent",
	page: "permissions",
	anchor: "permissions-agents",
	label: "Default permission per agent",
	sentence:
		"New threads start at this level. Change a thread’s level in its message box.",
	also: "permission access full access",
	description:
		"The permission level new threads on each agent start at. Full access lets the agent run any command and edit any file without asking. Kept per agent.",
	default: { follows: "the agent's own, else Supervised" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "accessLevels" },
	sensitivity: "read",
});

export const permissionsAlwaysAllowed = define.setting({
	id: "permissions.alwaysAllowed",
	page: "permissions",
	anchor: "permissions-always",
	label: "Always allowed",
	sentence: "What you answered with Always allow, newest first.",
	also: "permission approve remember rule allowlist command take back revoke",
	nav: true,
});

export const permissionsKeepTheGithubToken = define.setting({
	id: "permissions.keepTheGithubToken",
	page: "pullRequests",
	anchor: "harness-unattended-github-row",
	label: "Keep the GitHub token for scheduled runs",
	sentence: "Whether scheduled runs can push and comment as you.",
	also: "permission git token",
	description:
		"On: scheduled runs keep your GitHub token, so they can push and comment as you while you are away. Off removes it from their environment.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "unattendedGithub" },
	sensitivity: "read",
});
