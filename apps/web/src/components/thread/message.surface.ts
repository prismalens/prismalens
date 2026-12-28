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
			"message.sendAgain",
			"message.received",
		],
		more: ["message.copy", "message.fork", "message.edit"],
	},
	states: { default: "message-menu", phone: "response-actions" },
	marks: ["inbound"],
	data: [
		"threadRuns.openWindow",
		"threads.fork",
		"threads.rewind",
		"threadRuns.sendMessageAgain",
		"src/components/thread/message.actions.ts#messageCtx",
	],
	words: { marks: ["delivery"] },
	why: {
		line: "Right-click, or the response row, holds every way to copy, quote, fork or edit a transcript message.",
		issue: 1193,
	},
	tests: [
		"src/components/thread/Transcript.test.tsx",
		"src/components/kit/ResponseActions.test.tsx",
	],
});

/** A message that waits, at the end of the conversation: Send now, Edit and Remove. */
export const queuedSurface = defineSurface({
	id: "message.queued",
	label: "Queued message actions",
	menus: {
		context: [
			"message.queued.sendNow",
			"message.queued.edit",
			"message.queued.cancelEdit",
			"message.queued.remove",
		],
		more: [
			"message.queued.sendNow",
			"message.queued.edit",
			"message.queued.cancelEdit",
			"message.queued.remove",
		],
	},
	states: { default: "composer-waiting", phone: "composer-waiting" },
	marks: ["delivery"],
	data: [
		"threadRuns.editMessage",
		"threadRuns.openEdit",
		"threadRuns.keepEdit",
		"threadRuns.cancelEdit",
		"threadRuns.withdrawMessage",
		"threadRuns.line",
		"threadRuns.sendMessageNow",
		"threadRuns.restoreMessage",
		"src/lib/api/hooks/use-thread-runs-orpc.ts#useEditQueuedMessage",
		"src/components/thread/use-message-edit.ts#useMessageEdit",
		"src/lib/api/hooks/use-thread-runs-orpc.ts#useWithdrawQueuedMessage",
		"src/lib/api/hooks/use-thread-runs-orpc.ts#useSendQueuedNow",
		"src/lib/api/hooks/use-thread-runs-orpc.ts#useRestoreQueuedMessage",
	],
	words: { marks: ["delivery"] },
	why: {
		line: "A message that waits stands at the end of the conversation, where it can be sent now, edited or removed.",
		issue: 1024,
	},
	tests: [
		"src/components/thread/RunDock.test.tsx",
		"e2e/journeys/thread-recovery.spec.ts",
	],
});

/** A message the agent may not have read, above the ones that wait: Send again and Dismiss, or Send now for one its agent kept. */
export const unsureSurface = defineSurface({
	id: "message.unsure",
	label: "Actions for a message that may not have been read",
	menus: {
		context: [
			"message.unsure.sendAgain",
			"message.unsure.sendNow",
			"message.unsure.dismiss",
		],
		more: [
			"message.unsure.sendAgain",
			"message.unsure.sendNow",
			"message.unsure.dismiss",
		],
	},
	states: { default: "composer-waiting", phone: "composer-waiting" },
	marks: ["delivery"],
	data: [
		"threadRuns.line",
		"threadRuns.sendMessageAgain",
		"threadRuns.dismissMessage",
		"src/lib/api/hooks/use-thread-runs-orpc.ts#useSendMessageAgain",
		"src/lib/api/hooks/use-thread-runs-orpc.ts#useDismissMessage",
	],
	words: { marks: ["delivery"] },
	why: {
		line: "A message whose turn ended with no sign the agent read it stays at the end of the conversation until you send it again or dismiss it.",
		issue: 1334,
	},
	tests: ["src/components/thread/WaitingList.unsure.test.tsx"],
});
