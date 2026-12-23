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

/** Focuses a section's row in the docked box, or the box itself; false when no box is docked. */
function land(section: BoxSection): boolean {
	const box = document.querySelector<HTMLElement>(
		'[data-testid="details-dock"] [data-testid="details-card"]',
	);
	if (!box) return false;
	const el =
		box.querySelector<HTMLElement>(`[data-testid="details-${ROW[section]}"]`) ??
		box;
	focusable(el);
	// The box clips what is drawn outside a row.
	el.classList.add("-outline-offset-2");
	el.scrollIntoView({ block: "nearest" });
	el.focus({ preventScroll: true });
	return true;
}

/**
 * The details box as a place to open: beside the thread its row takes focus, and where it is not
 * docked its button in the header opens it. An address that asks for it opens it once it has rows.
 */
export function useOpenBox(o: {
	asked: BoxSection | undefined;
	/** The box has its rows. */
	ready: boolean;
	/** The address was followed. */
	onLanded: () => void;
}) {
	const [open, setOpen] = useState(false);
	const openBox = useCallback((section: BoxSection) => {
		if (!land(section)) setOpen(true);
	}, []);
	const { asked, ready } = o;
	const landed = useRef(o.onLanded);
	landed.current = o.onLanded;
	useEffect(() => {
		if (!asked || !ready) return;
		openBox(asked);
		landed.current();
	}, [asked, ready, openBox]);
	return { open, setOpen, openBox };
}
