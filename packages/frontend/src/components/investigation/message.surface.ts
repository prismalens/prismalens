// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A transcript message: right-click holds every copy, Quote and Ask in a new thread; the quiet response row (`more`) is Copy and Fork (sheet §2). */
export const messageSurface = defineSurface({
	id: "message",
	label: "Message actions",
	menus: {
		context: [
			"message.copy",
			"message.copyText",
			"-",
			"message.quote",
			"message.askNew",
			"message.quoteIn",
			"message.fork",
			"-",
			"message.edit",
			"message.received",
		],
		more: ["message.copy", "message.fork", "message.edit"],
	},
	states: { default: "message-menu", phone: "response-actions" },
	marks: ["inbound"],
	data: [
		"investigations.openWindow",
		"threads.fork",
		"threads.rewind",
		"src/components/investigation/message.actions.ts#messageCtx",
	],
	words: { marks: ["delivery"] },
	why: {
		line: "Right-click, or the response row, holds every way to copy, quote, fork or edit a transcript message.",
		issue: 1193,
	},
	tests: [
		"src/components/investigation/Transcript.test.tsx",
		"src/components/kit/ResponseActions.test.tsx",
	],
});

/** A message waiting for the agent's next pause, in the dock: Send now, Edit and Withdraw as icons (`more`). */
export const queuedSurface = defineSurface({
	id: "message.queued",
	object: "queued",
	label: "Queued message actions",
	menus: {
		context: ["queued.sendNow", "queued.edit", "queued.withdraw"],
		more: ["queued.sendNow", "queued.edit", "queued.withdraw"],
	},
	states: { default: "composer-queued", phone: "composer-queued" },
	marks: ["delivery"],
	data: [
		"investigations.editMessage",
		"investigations.withdrawMessage",
		"investigations.line",
		"investigations.sendMessageNow",
		"investigations.restoreMessage",
		"src/lib/api/hooks/use-investigations-orpc.ts#useEditQueuedMessage",
		"src/lib/api/hooks/use-investigations-orpc.ts#useWithdrawQueuedMessage",
		"src/lib/api/hooks/use-investigations-orpc.ts#useSendQueuedNow",
		"src/lib/api/hooks/use-investigations-orpc.ts#useRestoreQueuedMessage",
	],
	words: { marks: ["delivery"] },
	why: {
		line: "A message sent while the agent works waits for its next pause, shown muted under the box with Edit and Withdraw.",
		issue: 1024,
	},
	tests: [
		"src/components/investigation/RunDock.test.tsx",
		"e2e/journeys/thread-recovery.spec.ts",
	],
});
