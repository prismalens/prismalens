// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { confirmed, sendFeedbackTo } from "@/lib/feedback";
import type { ToastButton } from "@/lib/toast";

/** The presenter's one slot as a person sees it, for a test that draws no toast layer. */
export function feedbackScreen() {
	let slot: { words: string; action?: ToastButton; close: () => void } | null =
		null;
	sendFeedbackTo(({ title, description, action, onClosed }) => {
		const mine = {
			words: [title, description].filter(Boolean).join(": "),
			action,
			close: () => {
				slot = null;
				onClosed?.();
			},
		};
		slot = mine;
		return {
			id: "t",
			dismiss: () => {
				if (slot === mine) slot = null;
			},
		};
	});
	const shown = () => slot?.words ?? null;
	return {
		shown,
		/** Presses the notice's own button. */
		press: () => {
			if (!slot) throw new Error("no notice is shown");
			slot.action?.onClick();
		},
		/** What stands under any result: closes it, then lets an unrelated one come and go. */
		standing: () => {
			confirmed({ what: "Another action's result" });
			slot?.close();
			return shown();
		},
	};
}
