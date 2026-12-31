// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RefObject, useEffect, useRef, useState } from "react";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import { takesKeys } from "@/lib/takes-keys";
import type { RowAskState } from "./RowAsk";

const CARDS = "[data-testid=row-ask-card],[data-testid=row-rest-card]";

/** An answer or a menu open anywhere holds the stage: no resting card beside it. */
export const stageHeld = () =>
	!!document.querySelector("[data-testid=row-ask-card],[role=menu]");

/** Tab from a row goes into the card it opened. */
export const intoCard = () =>
	document
		.querySelector<HTMLElement>(
			`:is(${CARDS}) :is(button,input,textarea,a):not([aria-label=Close])`,
		)
		?.focus();

/**
 * A card with something to press opens once the pointer rests on its row, and stays while
 * the pointer is on either. The row itself never changes shape for it.
 */
export function useRowPop(live: boolean) {
	const [on, set] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const later = (to: boolean, ms: number) => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			if (!to || !stageHeld()) set(to);
		}, ms);
	};
	useEffect(() => () => clearTimeout(timer.current), []);
	const open = on && live;
	useEffect(() => {
		if (!on) return;
		const away = (e: Event) => {
			// A fact's popover hangs off the card, so scrolling it leaves the card open too.
			if (
				!(
					e.target instanceof Element &&
					e.target.closest(`${CARDS},[data-radix-popper-content-wrapper]`)
				)
			)
				set(false);
		};
		document.addEventListener("scroll", away, { capture: true, passive: true });
		return () =>
			document.removeEventListener("scroll", away, { capture: true });
	}, [on]);
	return {
		on: open,
		enter: () => (open ? clearTimeout(timer.current) : later(true, 350)),
		leave: () => later(false, 300),
		shut: () => {
			clearTimeout(timer.current);
			set(false);
		},
	};
}

/**
 * Runs `leave` once the pointer is over something outside `box`. An element replaced under the
 * pointer, as a row is when its menu's code loads, may never send its own leave.
 */
export function useOutside(
	box: RefObject<HTMLElement | null>,
	leave: () => void,
) {
	const latest = useRef(leave);
	latest.current = leave;
	const off = useRef<(() => void) | null>(null);
	const stop = () => {
		off.current?.();
		off.current = null;
	};
	useEffect(() => () => off.current?.(), []);
	const watch = () => {
		stop();
		const over = (e: Event) => {
			if (!(e.target instanceof Element)) return;
			if (box.current?.contains(e.target) || e.target.closest(CARDS)) return;
			stop();
			latest.current();
		};
		document.addEventListener("pointerover", over, { capture: true });
		off.current = () =>
			document.removeEventListener("pointerover", over, { capture: true });
	};
	return { watch, stop };
}

/** What Enter presses by itself; a list row's own link is where a card's keys are typed. */
const PRESSED_BY_ENTER =
	"button,a:not([data-list-row]),summary,select,[role=button],[role=menuitem]";

/** An open card's keys work wherever focus is: Y and N on an approval, 1 to 9 on a question. */
export function useAskKeys(open: boolean, ask: RowAskState) {
	const now = useRef(ask);
	now.current = ask;
	useEffect(() => {
		if (!open) return;
		const on = (e: KeyboardEvent) => {
			const at = e.target instanceof Element ? e.target : null;
			// A key held down is still the press that opened the card, and Enter would press the button it stands on.
			if (e.repeat && e.key === "Enter" && at?.closest(CARDS))
				return e.preventDefault();
			if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
			if (takesKeys(at)) return;
			const a = now.current;
			const k = e.key.toLowerCase();
			if (a.ask?.kind === "permission") {
				if (k === "y") a.approve();
				else if (k === "n") a.decline();
				else return;
			} else if (/^[1-9]$/.test(k)) a.pick(Number(k));
			else if (
				k === "enter" &&
				!a.single &&
				a.picked.length &&
				!at?.closest(PRESSED_BY_ENTER)
			)
				a.submit();
			else return;
			e.preventDefault();
			e.stopPropagation();
		};
		return listenKeys(on, { capture: true });
	}, [open]);
}
