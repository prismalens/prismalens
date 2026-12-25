// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RetrySends } from "@prismalens/contracts";

/** What a failed run's Retry says it does: only a message its agent gave no sign of reading goes again. */
export const RETRY_WORDS = {
	again: { label: "Retry", short: "Retry", hint: 'Sends "Try that again."' },
	unread: {
		label: "Retry and send again",
		short: "Send again",
		hint: "Sends your message again. Nothing shows it was read",
	},
	waiting: {
		label: "Retry and send next",
		short: "Send next",
		hint: "Sends the message that waits first",
	},
} as const satisfies Record<
	RetrySends | "again",
	{ label: string; short: string; hint: string }
>;
