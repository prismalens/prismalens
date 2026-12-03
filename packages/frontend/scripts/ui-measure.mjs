// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reads one design-matrix run (`matrix.json`) into per-state numbers; shared by
 * ui-budget.mjs (writes the ceilings) and check-ui-budget.mjs (holds a run to them).
 * The phone composer's chip row scrolls sideways on purpose, so it never counts.
 * Window scroll counts from the desktop shell's width up; a phone page scrolls its document.
 * `/_design` is a frameless catalogue of every state, one long page by design, so it never counts.
 */
import { readFileSync } from "node:fs";

/** The narrowest viewport held to no window scroll: `md`, where the sidebar shell starts. */
export const WINDOW_SCROLL_FROM = 768;

export function measures(dir) {
	const { report } = JSON.parse(readFileSync(`${dir}/matrix.json`, "utf8"));
	const out = {};
	for (const [state, m] of Object.entries(report)) {
		out[state] = {
			contrastFails: m.contrast.length,
			smallTargets: m.smallTargets.length,
			tapOverlaps: (m.tapOverlaps ?? []).length,
			clipped: m.clipped.length,
			sideways: (m.sideways ?? []).filter(
				(s) => !s.startsWith("composer-chips"),
			).length,
			windowScroll:
				(m.viewport?.width ?? 0) >= WINDOW_SCROLL_FROM &&
				!state.startsWith("design-gallery")
					? (m.windowScroll ?? []).length
					: 0,
			consoleErrors: state.startsWith("error-") ? m.consoleErrors.length : 0,
			otherAxe: m.axeOther.length,
			controls: m.controls ?? 0,
		};
	}
	return out;
}

/** Whether a run on `platform` is held to `budget`: its counts move with the OS's fonts and scrollbars (#1238). */
export function heldOn(budget, platform) {
	return !budget.platform || budget.platform === platform;
}
