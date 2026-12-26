// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const alwaysLine = defineSurface({
	id: "always.line",
	label: "Always allowed",
	menus: { context: ["always.place", "always.undo"] },
	states: { default: "always-lines", phone: "always-lines" },
	marks: [],
	data: [
		"allowances.list",
		"allowances.setEverywhere",
		"allowances.remove",
		"src/lib/api/hooks/use-allowances-orpc.ts#useAllowances",
	],
	words: {},
	why: {
		line: "An Always allow answer says in the conversation what it covers and where, and is changed or undone there.",
		issue: 1101,
	},
	tests: ["src/components/investigation/AlwaysLine.test.tsx"],
});
