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
	default: { follows: "the agent's own, else Full access" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "accessLevels" },
	sensitivity: "read",
});

export const permissionsAlwaysAllowed = define.setting({
	id: "permissions.alwaysAllowed",
	page: "permissions",
	anchor: "permissions-always",
	label: "Always allowed",
	sentence:
		"Commands you answered with Always allow, newest first. For anything else, the agent keeps what your answer covers.",
	also: "permission approve remember rule allowlist command take back revoke",
	nav: true,
});
