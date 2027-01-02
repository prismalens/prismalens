// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** What a person adds in an app that signs itself in: a command, or the address alone. */
export const appSetupBlock = define.block<{ text: string }>({
	id: "apps.setup",
	label: "Setup",
	copyLabel: "Copy",
	fold: "read",
	text: (d) => d.text,
	marks: [],
	states: { default: "settings-apps-connect", phone: "settings-apps-connect" },
});
