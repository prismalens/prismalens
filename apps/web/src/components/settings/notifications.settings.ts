// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const notificationsNotifications = define.setting({
	id: "notifications.notifications",
	page: "notifications",
	label: "Notifications",
	sentence: "Where findings and asks reach you.",
	also: "push alerts",
	nav: true,
});

export const notificationsLimits = define.setting({
	id: "notifications.limits",
	page: "notifications",
	anchor: "notify-limits",
	label: "Limits and what leaves this machine",
	sentence: "Browser requirements and the data sent with phone notifications.",
	also: "privacy https ios iphone home screen push data leaves machine",
	nav: true,
});

export const notificationsThreads = define.setting({
	id: "notifications.threads",
	page: "notifications",
	anchor: "notify-group-threads",
	label: "Threads",
	sentence: "Choose when threads can interrupt you.",
	also: "background always off",
	nav: true,
});

export const notificationsMode = define.setting({
	id: "notifications.mode",
	page: "notifications",
	label: "Notify by",
	sentence: "How threads reach you.",
	also: "notifications mode",
	description:
		"How a thread that needs you or ends reaches you: system notifications, or only inside PrismaLens.",
	default: { value: "notifications" },
	scope: "server",
	store: { kind: "settings", key: "attention.prefs", path: "mode" },
	sensitivity: "read",
});

export const notificationsNeedsYou = define.setting({
	id: "notifications.needsYou",
	page: "notifications",
	label: "When a thread needs you",
	sentence: "Notify when a thread asks you something.",
	also: "ask approval",
	description: "Notify when a thread waits on your answer or approval.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "attention.prefs", path: "events.needsYou" },
	sensitivity: "read",
});

export const notificationsFinished = define.setting({
	id: "notifications.finished",
	page: "notifications",
	label: "When a thread finishes",
	sentence: "Notify when a turn ends.",
	also: "done finished",
	description: "Notify when a thread's turn ends.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "attention.prefs", path: "events.finished" },
	sensitivity: "read",
});

export const notificationsFailed = define.setting({
	id: "notifications.failed",
	page: "notifications",
	label: "When a thread fails",
	sentence: "Notify when a turn fails.",
	also: "error failed",
	description: "Notify when a thread's turn fails.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "attention.prefs", path: "events.failed" },
	sensitivity: "read",
});

export const notificationsWhen = define.setting({
	id: "notifications.when",
	page: "notifications",
	label: "Notify when",
	sentence: "Whether to notify while PrismaLens is in front.",
	also: "focus background",
	description:
		"The fallback for groups with no policy of their own: Unfocused notifies only while PrismaLens is not the window in front, Always notifies either way. A group policy, such as the Threads choice, overrides it.",
	default: { value: "unfocused" },
	scope: "server",
	store: { kind: "settings", key: "attention.prefs", path: "when" },
	sensitivity: "read",
});
