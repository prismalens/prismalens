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
	data: ["toolClients.manage.setup"],
	words: {},
	why: {
		line: "An app PrismaLens can't set up itself needs its address, or the command that adds it.",
		issue: 1241,
	},
	tests: ["src/components/apps/ConnectedApps.test.tsx"],
});
