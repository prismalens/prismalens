// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactElement } from "react";
import { confirmed, sendFeedbackTo } from "@/lib/feedback";

/** The presenter's one slot as a person sees it, for a test that draws no toast layer. */
export function feedbackScreen() {
	let slot: { words: string; action: unknown; close: () => void } | null = null;
	sendFeedbackTo(({ title, description, action, onOpenChange }) => {
		const mine = {
			words: [title, description].filter(Boolean).join(": "),
			action,
			close: () => {
				slot = null;
				onOpenChange?.(false);
			},
		};
		slot = mine;
		return {
			id: "t",
			dismiss: () => {
				if (slot === mine) slot = null;
			},
			update: () => {},
		};
	});
	const shown = () => slot?.words ?? null;
	return {
		shown,
		/** Presses the notice's own button. */
		press: () => {
			if (!slot) throw new Error("no notice is shown");
			(slot.action as ReactElement<{ onClick: () => void }>).props.onClick();
		},
		/** What stands under any result: closes it, then lets an unrelated one come and go. */
		standing: () => {
			confirmed({ what: "Another action's result" });
			slot?.close();
			return shown();
		},
	};
}
