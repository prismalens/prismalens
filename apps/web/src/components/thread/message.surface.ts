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
});

/** A message waiting for the agent, above the message box: its actions as icons (`more`). */
export const queuedSurface = defineSurface({
	id: "message.queued",
	object: "queued",
	label: "Queued message actions",
	menus: {
		context: [
			"queued.sendNow",
			"queued.up",
			"queued.down",
			"-",
			"queued.edit",
			"queued.withdraw",
		],
		more: [
			"queued.sendNow",
			"queued.up",
			"queued.down",
			"queued.edit",
			"queued.withdraw",
		],
	},
	states: { default: "composer-queued", phone: "composer-queued" },
	marks: ["delivery"],
});
