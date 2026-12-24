// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The narrowest the transcript may get beside the box, and the gap between them. */
export const TRANSCRIPT_MIN = 560;
export const DOCK_GAP = 16;

/** The box's width, from its one token (`--box-w` in styles/tokens.css); 0 where no stylesheet is. */
export function boxWidth(): number {
	if (typeof document === "undefined") return 0;
	return (
		Number.parseFloat(
			getComputedStyle(document.documentElement).getPropertyValue("--box-w"),
		) || 0
	);
}

/** Docked while the transcript keeps its minimum beside the box; a button otherwise. */
export function dockFor(
	areaWidth: number,
	box = boxWidth(),
): "docked" | "button" {
	return areaWidth - box - DOCK_GAP >= TRANSCRIPT_MIN ? "docked" : "button";
}
