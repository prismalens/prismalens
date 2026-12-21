// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const inboundRow = defineSurface({
	id: "inbound.row",
	label: "Incoming message actions",
	// A failed row draws its `more` steps under it (#1101 category 10).
	menus: {
		context: ["inbound.sendAgain", "inbound.openPr"],
		more: ["inbound.sendAgain", "inbound.openPr"],
	},
	states: { default: "inbound-rows", phone: "inbound-rows" },
	marks: ["inbound", "status"],
	data: [
		"threads.inboundOriginal",
		"src/lib/thread-window/use-thread-window.ts#useThreadWindow",
		"src/lib/inbound-rows.ts#foldInbound",
	],
	words: {
		status: ["waiting", "done", "failed"],
		marks: ["inbound", "status"],
		conditions: ["limit.rate-limited"],
	},
	why: {
		line: "A message from another thread, a schedule or a pull request is one quiet line with its delivery state, and a failed one can be sent again.",
		issue: 1101,
	},
	tests: [
		"src/components/investigation/transcript/InboundRow.send.test.tsx",
		"src/lib/inbound-rows.test.ts",
	],
});
