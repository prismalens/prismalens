// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** The return address a service asks for when the person makes their own app there. */
export const returnAddressBlock = define.block<{ address: string }>({
	id: "tools.returnAddress",
	label: "Return address",
	copyLabel: "Copy address",
	fold: "read",
	text: (d) => d.address,
	marks: [],
	states: { default: "settings-tools-ways", phone: "settings-tools-ways" },
	data: ["settings.agentSetup.sharedSet"],
	words: {},
	why: {
		line: "A service that lets no app register itself needs this address when the person makes their own app there.",
		issue: 1180,
	},
	tests: ["src/components/settings/ToolAccess.test.tsx"],
});
