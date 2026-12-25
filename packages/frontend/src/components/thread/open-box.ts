// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useCallback, useEffect, useRef, useState } from "react";
import { focusable } from "@/components/kit/Menu";
import type { BoxSection } from "./panel/panel-model";

/** The box's row each section lands on. */
const ROW: Record<BoxSection, string> = {
	workspace: "place",
	scheduled: "schedule",
	machine: "machine",
};

/** How long an address waits for its row; past it the person has moved on. */
const WAIT_MS = 10_000;

/** Text selected outside the box is being read or copied: the box is shown, and focus stays. */
function selectingOutside(box: HTMLElement): boolean {
	const s = window.getSelection();
	return !!s && !s.isCollapsed && !box.contains(s.anchorNode);
}

/** Shows a section's row, or the box itself when a person hid that row; false until its row is drawn. */
function land(section: BoxSection): boolean {
	const box = document.querySelector<HTMLElement>(
		'[data-testid="details-card"]:not([aria-busy])',
	);
	if (!box || box.querySelector(`[data-wait="${ROW[section]}"]`)) return false;
	const el =
		box.querySelector<HTMLElement>(`[data-testid="details-${ROW[section]}"]`) ??
		box;
	el.scrollIntoView({ block: "nearest" });
	if (selectingOutside(box)) return true;
	focusable(el);
	// The box clips what is drawn outside a row.
	el.classList.add("-outline-offset-2");
	el.focus({ preventScroll: true });
	return true;
}

/**
 * The details box as a place to open: beside the thread its row takes focus; where it isn't
 * docked its header button opens it first. `onDrawn` is the box's word that its rows are there.
 */
export function useOpenBox(o: {
	/** The section an address asks for. */
	asked: BoxSection | undefined;
	docked: boolean;
	/** The address was followed. */
	onLanded: () => void;
}) {
	const [open, setOpen] = useState(false);
	const waiting = useRef<BoxSection | null>(null);
	const docked = useRef(o.docked);
	docked.current = o.docked;
	const frame = useRef(0);
	/** The row last landed on, for a pop-up whose box then moves beside the thread. */
	const last = useRef<BoxSection | null>(null);
	useEffect(() => () => cancelAnimationFrame(frame.current), []);
	/** Lands on a later frame: a row can come after the box, once its own read is in. */
	const landSoon = useCallback(() => {
		cancelAnimationFrame(frame.current);
		const until = Date.now() + WAIT_MS;
		const look = () => {
			const section = waiting.current;
			if (!section) return;
			if (land(section)) {
				waiting.current = null;
				last.current = section;
			} else if (Date.now() < until)
				frame.current = requestAnimationFrame(look);
		};
		frame.current = requestAnimationFrame(look);
	}, []);
	const openBox = useCallback(
		(section: BoxSection) => {
			if (land(section)) return;
			waiting.current = section;
			// A pop-up opened now takes focus first; its `onDrawn` lands after that.
			if (document.querySelector('[data-testid="details-card"]')) landSoon();
			else if (!docked.current) setOpen(true);
		},
		[landSoon],
	);
	const onDrawn = landSoon;
	useEffect(() => {
		if (!o.docked || !open) return;
		// A closing panel makes room, so the box leaves its pop-up: focus goes with it.
		setOpen(false);
		waiting.current ??= last.current;
		landSoon();
	}, [o.docked, open, landSoon]);
	useEffect(() => {
		if (!open) last.current = null;
	}, [open]);
	const landed = useRef(o.onLanded);
	landed.current = o.onLanded;
	useEffect(() => {
		if (!o.asked) return;
		openBox(o.asked);
		landed.current();
	}, [o.asked, openBox]);
	return { open, setOpen, openBox, onDrawn };
}
