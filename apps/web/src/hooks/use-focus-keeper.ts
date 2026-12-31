// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RefObject, useCallback, useEffect } from "react";

const rowsIn = (el: ParentNode | null) => [
	...(el?.querySelectorAll<HTMLElement>("[data-list-row]") ?? []),
];
const onScreen = (el: Element) => el.getClientRects().length > 0;
const nothingFocused = () =>
	!document.activeElement || document.activeElement === document.body;
/** Drawn away from the row or button it belongs to. */
const FLOATS = "[data-float],[role=menu]";
const DOCK = "[data-testid^=ask-dock]";
const TRY_MS = 50;

/** The controls of the ask that waits in the open thread; null once no ask does. */
function dockControls(): HTMLElement[] | null {
	const docks = [...document.querySelectorAll<HTMLElement>(DOCK)].filter(
		onScreen,
	);
	if (docks.length === 0) return null;
	return docks
		.flatMap((d) => [
			...(d.matches("button") ? [d] : []),
			...d.querySelectorAll<HTMLElement>("button,input,textarea"),
		])
		.filter((c) => !c.matches(":disabled") && onScreen(c));
}

/** The message box; on a touch screen the page itself, so no keyboard rises unasked. */
function threadHome(): HTMLElement | null {
	const page = document.querySelector<HTMLElement>("[data-testid=thread-page]");
	const box = page?.querySelector<HTMLElement>(
		"[contenteditable=true],textarea[data-testid=composer-input]",
	);
	if (box && !window.matchMedia("(pointer: coarse)").matches) return box;
	if (page) {
		page.tabIndex = -1;
		page.style.outline = "none";
	}
	return page;
}

/**
 * Focus never falls to the page: when what held it goes away or turns off, focus moves to the
 * row it acted on, else that row's neighbour, else what opened the menu, or the next ask.
 */
export function useFocusKeeper() {
	useEffect(() => {
		let held: HTMLElement | null = null;
		let row: string | null = null;
		let near: string[] = [];
		let opener: HTMLElement | null = null;
		const rows = () =>
			[...document.querySelectorAll<HTMLElement>("[data-row]")].filter(
				onScreen,
			);
		const rowLink = (id: string) =>
			rows()
				.find((r) => r.dataset.row === id)
				?.querySelector<HTMLElement>("[data-list-row]");
		const note = (el: Element) => {
			const floats = el.closest(FLOATS);
			const of =
				el.closest<HTMLElement>("[data-row],[data-row-of]") ??
				(floats && document.querySelector<HTMLElement>("[data-card-open]"));
			const id = of?.dataset.row ?? of?.dataset.rowOf;
			if (!id) {
				// A menu still belongs to the row last touched.
				if (!floats) row = null;
				return;
			}
			row = id;
			const ids = rows().map((r) => r.dataset.row ?? "");
			const at = ids.indexOf(id);
			if (at >= 0)
				near = [
					...ids.slice(at + 1, at + 4),
					...ids.slice(Math.max(0, at - 3), at).reverse(),
				];
		};
		const land = (was: HTMLElement, asked: boolean, tries: number) => {
			// A control just turned off can still count as focused for a frame.
			if (!nothingFocused() && document.activeElement !== was) return;
			const dock = asked ? dockControls() : null;
			const to = asked
				? // An answer on its way leaves the ask there, all its controls off.
					dock
					? dock[0]
					: threadHome()
				: opener?.isConnected && onScreen(opener)
					? opener
					: row && [row, ...near].map(rowLink).find(Boolean);
			if (to) to.focus({ preventScroll: true });
			else if (tries > 0) setTimeout(() => land(was, asked, tries - 1), TRY_MS);
		};
		const lost = (el: HTMLElement) =>
			!el.isConnected || el.matches(":disabled");
		const check = () => {
			if (!held || !lost(held)) return;
			const was = held;
			const asked = !!was.closest(DOCK);
			held = null;
			// A slow server holds an answer a while; a list row is there at once or not at all.
			requestAnimationFrame(() => land(was, asked, asked ? 200 : 10));
		};
		const onFocus = (e: FocusEvent) => {
			if (!(e.target instanceof HTMLElement)) return;
			if (!e.target.closest("[role=menu]")) opener = null;
			else if (held && !held.closest("[role=menu]")) opener = held;
			held = e.target;
			note(e.target);
		};
		// Left on purpose (Escape, a press on the page), not lost: nothing brings it back.
		const onBlur = (e: FocusEvent) => {
			const el = e.target;
			queueMicrotask(() => {
				if (held && held === el && !lost(held) && nothingFocused()) held = null;
			});
		};
		const onDown = (e: PointerEvent) => {
			if (e.target instanceof Element) note(e.target);
		};
		const seen = new MutationObserver(check);
		document.addEventListener("focusin", onFocus);
		document.addEventListener("focusout", onBlur);
		document.addEventListener("pointerdown", onDown, true);
		seen.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["disabled"],
		});
		return () => {
			document.removeEventListener("focusin", onFocus);
			document.removeEventListener("focusout", onBlur);
			document.removeEventListener("pointerdown", onDown, true);
			seen.disconnect();
		};
	}, []);
}

/**
 * Sends focus to a thread's row once it is drawn (`null`: the list's first row), unless the
 * person has gone elsewhere.
 */
export function useLandOnRow(ref: RefObject<HTMLElement | null>) {
	return useCallback(
		(id: string | null) => {
			const land = (tries: number) => {
				const at = document.activeElement;
				if (at && at !== document.body && !ref.current?.contains(at)) return;
				const rows = rowsIn(ref.current);
				const row = id ? rows.find((r) => r.dataset.id === id) : rows[0];
				if (row) row.focus({ preventScroll: true });
				else if (tries > 0) setTimeout(() => land(tries - 1), 50);
			};
			// Never within the same key press, which would open the row.
			setTimeout(() => land(60), 120);
		},
		[ref],
	);
}
