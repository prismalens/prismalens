// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect } from "react";

const ROW = "[data-f2]";
const rowLink = (id: string | null) =>
	id ? document.querySelector<HTMLElement>(`[data-f2="${CSS.escape(id)}"] [data-list-row]`) : null;

/**
 * Focus never falls to the page: when the control that held it goes away, focus moves to the row it
 * acted on, else to that row's neighbour, else to the panel or box that took its place.
 */
export function useFocusKeeper() {
	useEffect(() => {
		let held: HTMLElement | null = null;
		let row: string | null = null;
		let near: string[] = [];
		let inList = false;
		let inAsk = false;
		// Where it stood in the box, so the row that takes its place is next.
		let inBox = -1;
		// The page it was held on: another thread's box is not where a link from this one lands.
		let heldOn = "";
		const boxed = () => [...document.querySelectorAll<HTMLElement>("[data-testid=details-card] :is(a,button):not(:disabled)")].filter((x) => x.getClientRects().length > 0);
		// The row or box line whose card or menu holds focus.
		let host: HTMLElement | null = null;
		const note = (el: Element | null) => {
			const card = el?.closest("[data-testid=row-ask-card],[data-testid=row-rest-card],[role=menu]");
			if (card) host = document.querySelector<HTMLElement>("[data-card-open]") ?? host;
			else if (el) host = null;
			// A card opened from a row outside the list belongs to that row alone.
			if (card && host && !host.closest(ROW)) { row = null; inBox = boxed().findIndex((x) => host?.contains(x)); }
			const at = (el?.closest<HTMLElement>(ROW) ?? (card && host?.closest<HTMLElement>(ROW)))?.dataset.f2;
			if (!at) return;
			row = at;
			const ids = [...document.querySelectorAll<HTMLElement>(ROW)].map((r) => r.dataset.f2 ?? "");
			const i = ids.indexOf(at);
			near = [...ids.slice(i + 1, i + 4), ...ids.slice(Math.max(0, i - 3), i).reverse()];
		};
		// What a menu was opened from: it takes focus back when the menu closes.
		let before: HTMLElement | null = null;
		const onFocus = (e: FocusEvent) => {
			if (held && !held.closest("[role=menu]")) before = held;
			held = e.target as HTMLElement;
			heldOn = window.location.pathname;
			inBox = held.closest("[data-testid=details-card]") ? boxed().indexOf(held) : -1;
			inAsk = !!held.closest("[data-testid^=ask-dock]");
			inList = !!held.closest("[data-testid=thread-list],[data-testid=thread-search]");
			// A row's card or menu is drawn elsewhere; it still belongs to the row last touched.
			if (!held.closest("[data-testid=row-ask-card],[data-testid=row-rest-card],[role=menu],[data-testid=f2-list],[data-f2]")) row = null;
			note(held);
		};
		const onDown = (e: PointerEvent) => note(e.target as Element);
		const seen = new MutationObserver(() => {
			// A button that just did its work is off, which drops focus while it still stands there.
			if (!held || (held.isConnected && !held.matches(":disabled")) || (document.activeElement && document.activeElement !== document.body)) return;
			// Only a panel may still be loading; from the list or Search the open thread's row is next at once.
			const slow = !inList && inBox < 0;
			const asked = inAsk;
			// The page is drawn anew once its thread loads, and focus follows it.
			const moved = held.dataset.testid === "thread-page" || (inBox >= 0 && heldOn !== window.location.pathname);
			const spot = moved ? -1 : inBox;
			if (moved) { row = null; host = null; }
			const opener = held.closest("[role=menu]") || held.getAttribute("role") === "menu" ? before : null;
			held = null;
			// A panel that takes the control's place may still be loading: wait for it before the bar.
			let tries = 0;
			const land = () => {
				if (document.activeElement && document.activeElement !== document.body) return;
				// A tab the address already asks for may still be loading.
				const opening = spot >= 0 && /section=|panel=/.test(window.location.search);
				const onThread = window.location.pathname.startsWith("/threads/");
				const page = document.querySelector<HTMLElement>("[data-testid=thread-page]");
				// A thread just opened may not be drawn yet; its page is where focus goes.
				const last = ++tries > (opening || (onThread && !page) ? 100 : slow ? 20 : 2);
				if (opener?.isConnected && opener.getClientRects().length > 0) return opener.focus({ preventScroll: true });
				// Answered in the thread: the next request, else the message box.
				if (asked && page) {
					const at = [...page.querySelectorAll<HTMLElement>("[data-testid^=ask-dock]:is(button,input,textarea):not(:disabled),[data-testid^=ask-dock] :is(button,input,textarea):not(:disabled),[contenteditable=true]")].find((x) => x.getClientRects().length > 0);
					if (at) return at.focus({ preventScroll: true });
					if (tries < 60) return void setTimeout(land, 50);
				}
				if (moved && page) { page.tabIndex = -1; page.style.outline = "none"; return page.focus({ preventScroll: true }); }
				const next =
					rowLink(row) ??
					(row ? near.map(rowLink).find(Boolean) : null) ??
					(spot >= 0 ? boxed()[Math.min(spot, boxed().length - 1)] : null) ??
					(host?.isConnected ? host.querySelector<HTMLElement>("a,button") : null) ??
					[...(slow || opening ? ["[data-f2-land=list]", "[data-f2-land]", "[data-testid=f2-tab-body] :is(a,button,input,textarea,[tabindex='0']):not(:disabled)"] : []), // Another thread's row would open that one on Enter, so an open thread takes focus itself.
						...(last ? [`[data-f2] [data-list-row][href="${window.location.pathname}"]`, ...(onThread ? [] : ["[data-f2] [data-list-row]", "[data-testid=f2-bar] button:not(:disabled)"])] : [])]
						.flatMap((at) => [...document.querySelectorAll<HTMLElement>(at)])
						.find((el) => el.getClientRects().length > 0);
				if (next) next.focus({ preventScroll: true });
				else if (!last) setTimeout(land, 50);
				else {
					// A phone has no list on screen: the page itself, so the next Tab or swipe starts there.
					if (page) { page.tabIndex = -1; page.style.outline = "none"; page.focus({ preventScroll: true }); }
				}
			};
			requestAnimationFrame(land);
		});
		document.addEventListener("focusin", onFocus);
		document.addEventListener("pointerdown", onDown, true);
		seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
		return () => {
			document.removeEventListener("focusin", onFocus);
			document.removeEventListener("pointerdown", onDown, true);
			seen.disconnect();
		};
	}, []);
}
