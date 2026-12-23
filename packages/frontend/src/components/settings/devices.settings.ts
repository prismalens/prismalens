// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const devicesDevices = define.setting({
	id: "devices.devices",
	page: "devices",
	group: "Devices",
	anchor: "devices-list",
	label: "Paired devices",
	sentence: "Phones and computers paired with this instance.",
	also: "phone pair revoke",
	nav: true,
});

export const devicesPush = define.setting({
	id: "devices.push",
	page: "devices",
	group: "Devices",
	anchor: "devices-push",
	label: "Phone push",
	sentence: "Turn push on for this device; Test sends one to any device.",
	also: "push notifications web push test phone",
	description:
		"Whether this device receives Web Push notifications. The subscription is a credential, so an agent sees only whether it is on.",
	default: { value: false },
	scope: "device",
	store: { kind: "column", key: "PushSubscription" },
	sensitivity: "credential",
	control: { kind: "panel", in: "devices.devices" },
});
