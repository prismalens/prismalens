// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const telemetryUsageData = define.setting({
	id: "telemetry.usageData",
	page: "telemetry",
	anchor: "telemetry-row",
	label: "Share usage counts",
	sentence: "Feature use under a random install id; never a repo or a prompt.",
	also: "telemetry analytics usage data",
	description:
		"Share anonymous feature-use counts under a random install id. Unanswered counts as off. Never sends a repository or a prompt.",
	default: { value: null },
	scope: "server",
	store: { kind: "settings", key: "TELEMETRY", path: "choice" },
	sensitivity: "read",
	env: "PRISMALENS_TELEMETRY",
});
