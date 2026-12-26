// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useCallback, useEffect, useRef } from "react";
import { listenKeys } from "@/hooks/use-global-shortcuts";

const STOPS =
	'button,a[href],input,select,textarea,[contenteditable="true"],[tabindex]';
/** The answer a waiting ask leads with: approve, the first option, the first field. */
const LEADS = [
	'[data-testid="ask-dock-allow"]',
	'[data-testid="ask-dock-option"]',
	"form input, form button",
	'[data-testid="ask-dock-deny"]',
];

/** What Tab stops at inside, in order. */
const stopsIn = (el: Element) =>
	[...el.querySelectorAll<HTMLElement>(STOPS)].filter(
		(s) =>
			s.tabIndex >= 0 &&
			!s.matches(":disabled") &&
			s.getClientRects().length > 0,
	);

/**
 * A docked ask stands above the message box, so Tab from the box would pass it by. The returned
 * function moves focus to its answer; Tab past the card then goes on after the box, not back into it.
 */
export function useAskTab(root: { readonly current: HTMLElement | null }) {
	const fromBox = useRef(false);
	useEffect(
		() =>
			listenKeys((e) => {
				if (e.key !== "Tab" || e.shiftKey || !fromBox.current) return;
				const card = root.current?.querySelector('[data-testid="ask-dock"]');
				if (!root.current || !card?.contains(e.target as Node)) return;
				if (stopsIn(card).at(-1) !== e.target) return;
				fromBox.current = false;
				const next = stopsIn(root.current).find(
					(s) =>
						!s.isContentEditable &&
						!card.contains(s) &&
						card.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING,
				);
				if (!next) return;
				e.preventDefault();
				next.focus();
			}),
		[root],
	);
	return useCallback((): boolean => {
		const card = root.current?.querySelector('[data-testid="ask-dock"]');
		if (!card) return false;
		const stops = stopsIn(card);
		const lead =
			LEADS.map((l) => stops.find((s) => s.matches(l))).find(Boolean) ??
			stops[0];
		if (!lead) return false;
		fromBox.current = true;
		lead.focus();
		return true;
	}, [root]);
}
