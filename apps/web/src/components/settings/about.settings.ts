// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const aboutUpdates = define.setting({
	id: "about.updates",
	page: "about",
	anchor: "about-updates",
	label: "Updates",
	sentence: "Version, channel and upgrades.",
	also: "version upgrade release",
	nav: true,
});

export const aboutAutoInstall = define.setting({
	id: "about.autoInstall",
	page: "about",
	label: "Install updates",
	sentence: "Whether an update installs when idle or only notifies you.",
	also: "update upgrade install automatic",
	description:
		"Notify tells you an update is ready; Idle installs it when no run is working.",
	default: { value: "notify" },
	scope: "server",
	store: { kind: "settings", key: "update.prefs", path: "autoInstall" },
	sensitivity: "read",
});

export const aboutCheckForUpdates = define.setting({
	id: "about.checkForUpdates",
	page: "about",
	label: "Check for updates",
	sentence: "Whether PrismaLens looks for new versions.",
	also: "update version check",
	description:
		"Checks the release feed for a newer version. Off stops the check; the environment variable can force it off.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "update.prefs", path: "checkForUpdates" },
	sensitivity: "read",
	env: "PRISMALENS_UPDATE_CHECK",
});

export const aboutChannel = define.setting({
	id: "about.channel",
	page: "about",
	label: "Update channel",
	sentence: "Which releases updates come from.",
	also: "channel beta stable release",
	description:
		"Stable gets releases; other channels get earlier builds that may break.",
	default: { value: "stable" },
	scope: "server",
	store: { kind: "file", key: "config/channel.json" },
	sensitivity: "read",
	env: "PRISMALENS_UPDATE_CHANNEL",
});
