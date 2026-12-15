// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const notificationsNotifications = define.setting({
	id: "notifications.notifications",
	page: "notifications",
	label: "Notifications",
	sentence: "Where findings and asks reach you.",
	also: "slack push alerts",
});

export const notificationsLimits = define.setting({
	id: "notifications.limits",
	page: "notifications",
	anchor: "notify-limits",
	label: "Limits and what leaves this machine",
	sentence:
		"Browser requirements, phone push data and automatic Slack posts for incident runs.",
	also: "privacy https ios iphone home screen push data leaves machine",
});

export const notificationsThreads = define.setting({
	id: "notifications.threads",
	page: "notifications",
	anchor: "notify-group-threads",
	label: "Threads",
	sentence: "Choose when threads can interrupt you.",
	also: "background always off",
});
