// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reads one design-matrix run (`matrix.json`) into per-state numbers; shared by
 * ui-budget.mjs (writes the ceilings) and check-ui-budget.mjs (holds a run to them).
 * The phone composer's chip row scrolls sideways on purpose, so it never counts.
 * Window scroll counts from the desktop shell's width up; a phone page scrolls its document.
 * Long explanations count in every state and have no ceiling.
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
				// `/_design` is a dev gallery of every state on one page, not a user surface.
				!state.startsWith("design-gallery")
					? (m.windowScroll ?? []).length
					: 0,
			longText: (m.longText ?? []).length,
			consoleErrors: state.startsWith("error-") ? m.consoleErrors.length : 0,
			otherAxe: m.axeOther.length,
			controls: m.controls ?? 0,
			rowHeights: (m.rowHeights ?? []).length,
			hoverShifts: (m.hoverShifts ?? []).length,
			stateLooks: Object.values(m.looks ?? {}).filter((c) => c.length > 1)
				.length,
		};
	}
	return out;
}

/** Rules 22 to 24, held on every state: 0 unless ui-budget.json's `shape` lists more. */
export const SHAPE = ["rowHeights", "hoverShifts", "stateLooks"];

/** The measurements of rules 22 to 25 and long text that no shot of a run holds: it predates them, so it is not clean. */
export function unmeasured(report) {
	const shots = Object.values(report);
	return ["rowHeights", "hoverShifts", "looks", "boxBlocks", "longText"].filter(
		(f) => !shots.some((m) => f in m),
	);
}

/** Each state whose constant-shape count is over its ceiling. */
export function shapeFaults(now, shape = {}) {
	return Object.entries(now).flatMap(([state, m]) =>
		SHAPE.filter((f) => m[f] > (shape[state]?.[f] ?? 0)).map(
			(f) => `${state} ${f}: ${shape[state]?.[f] ?? 0} -> ${m[f]}`,
		),
	);
}

/**
 * Each state drawn in one colour on one page and in another on a second, in the same theme.
 * Two colours on one page are that page's `stateLooks`, held by its ceiling.
 */
export function lookFaults(report) {
	const first = {};
	const out = new Set();
	for (const [shot, m] of Object.entries(report)) {
		const theme = shot.endsWith("-light") ? "light" : "dark";
		for (const [state, colours] of Object.entries(m.looks ?? {})) {
			if (colours.length !== 1) continue;
			const [colour] = colours;
			first[`${theme} ${state}`] ??= { colour, shot };
			const was = first[`${theme} ${state}`];
			if (was.colour !== colour)
				out.add(
					`${theme} ${state}: ${was.colour} on ${was.shot}, ${colour} on ${shot}`,
				);
		}
	}
	return [...out];
}

/** Each shot whose details box orders its blocks unlike the fullest box; a block with no rows is left out. */
export function boxFaults(report) {
	const boxes = Object.entries(report).filter(([, m]) => m.boxBlocks?.length);
	const [fullest, frame] = boxes.reduce(
		(a, b) => (b[1].boxBlocks.length > a[1].boxBlocks.length ? b : a),
		["", { boxBlocks: [] }],
	);
	const want = (blocks) =>
		frame.boxBlocks.filter((b) => blocks.includes(b)).join(", ");
	return boxes
		.filter(([, m]) => m.boxBlocks.join(", ") !== want(m.boxBlocks))
		.map(
			([state, m]) =>
				`${state} box: ${m.boxBlocks.join(", ")}, but ${fullest} has ${frame.boxBlocks.join(", ")}`,
		);
}

/** Whether a run on `platform` is held to `budget`: its counts move with the OS's fonts and scrollbars (#1238). */
export function heldOn(budget, platform) {
	return !budget.platform || budget.platform === platform;
}
