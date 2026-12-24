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

/** Text selected outside the box is being read or copied: the box is shown, and focus stays. */
function selectingOutside(box: HTMLElement): boolean {
	const s = window.getSelection();
	return !!s && !s.isCollapsed && !box.contains(s.anchorNode);
}

/** Shows a section's row, or the box itself when a person hid that row; false while no box is drawn. */
function land(section: BoxSection): boolean {
	const box = document.querySelector<HTMLElement>(
		'[data-testid="details-card"]:not([aria-busy])',
	);
	if (!box) return false;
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
	const openBox = useCallback((section: BoxSection) => {
		if (land(section)) return;
		waiting.current = section;
		if (!docked.current) setOpen(true);
	}, []);
	const onDrawn = useCallback(() => {
		// After the pop-up has put focus on its own first control.
		requestAnimationFrame(() => {
			const section = waiting.current;
			if (section && land(section)) waiting.current = null;
		});
	}, []);
	const landed = useRef(o.onLanded);
	landed.current = o.onLanded;
	useEffect(() => {
		if (!o.asked) return;
		openBox(o.asked);
		landed.current();
	}, [o.asked, openBox]);
	return { open, setOpen, openBox, onDrawn };
}
