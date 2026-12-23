// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const telemetryUsageData = define.setting({
	id: "telemetry.usageData",
	page: "telemetry",
	group: "Privacy",
	order: 1,
	anchor: "telemetry-row",
	label: "Share usage counts",
	sentence: "Feature use under a random install id; never a prompt or a repo.",
	also: "telemetry analytics usage data",
	description:
		"Share anonymous feature-use counts under a random install id. Unanswered counts as off. Never sends a repository or a prompt.",
	default: { value: "off" },
	scope: "server",
	store: { kind: "settings", key: "TELEMETRY", path: "choice" },
	sensitivity: "read",
	env: "PRISMALENS_TELEMETRY",
	options: [
		{ value: "on", label: "Share" },
		{ value: "off", label: "Don't share" },
	],
});

export const telemetrySent = define.setting({
	id: "telemetry.sent",
	page: "telemetry",
	group: "Privacy",
	order: 2,
	anchor: "telemetry-disclosure-row",
	label: "What is sent",
	sentence:
		"What is sent, what never is, how long it is kept, and the last 20 events.",
	also: "telemetry events install id recently sent posthog",
	nav: true,
});
