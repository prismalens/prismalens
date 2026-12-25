// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** The send button while messages can wait: a long press or right-click offers Send now. */
export const composerSend = defineSurface({
	id: "composer.send",
	object: "send",
	label: "Send options",
	menus: { context: ["send.now"], more: ["send.now"] },
	states: { default: "composer-send", phone: "composer-send" },
	marks: [],
	data: ["investigations.message"],
	words: {},
	why: {
		line: "A phone has no Ctrl key, so holding the send button offers Send now and names what it does to the work.",
		issue: 1334,
	},
	tests: ["src/components/thread/Composer.line.test.tsx"],
});
