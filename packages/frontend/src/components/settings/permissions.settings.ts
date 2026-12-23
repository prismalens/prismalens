// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const permissionsDefaultPermissionPerAgent = define.setting({
	id: "permissions.defaultPermissionPerAgent",
	page: "permissions",
	group: "Each agent",
	anchor: "permissions-agents",
	label: "New threads start at",
	sentence: "The level a new thread starts at.",
	also: "permission levels sandbox access ladder approve ask always supervised auto-accept edits auto full access",
	description:
		"The permission level new threads on each agent start at. Full access lets the agent run any command and edit any file without asking. Kept per agent.",
	default: { follows: "agent's own, else Supervised" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "accessLevels" },
	sensitivity: "read",
	control: { kind: "own", wide: true },
	overriddenBy: "thread",
});

export const permissionsKeepTheGithubToken = define.setting({
	id: "permissions.keepTheGithubToken",
	page: "permissions",
	group: "What agents receive",
	order: 1,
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
	hostOnly: true,
	risk: "Can push and comment as you",
});
