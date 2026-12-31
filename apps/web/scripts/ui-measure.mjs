// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reads one design-matrix run (`matrix.json`) into the faults a person meets and the shape
 * numbers that are only reported; shared by check-ui-budget.mjs and ui-budget.mjs.
 */
import { readFileSync } from "node:fs";

/** The narrowest viewport held to no window scroll: `md`, where the sidebar shell starts. */
export const WINDOW_SCROLL_FROM = 768;

/** Reads a run; a file without its two parts is an unreadable run, never a clean one. */
export function readRun(dir) {
	const { report, walk } = JSON.parse(
		readFileSync(`${dir}/matrix.json`, "utf8"),
	);
	return { report: report ?? {}, walk: walk ?? {} };
}

const LISTS = [
	"contrast",
	"smallTargets",
	"tapOverlaps",
	"clipped",
	"sideways",
	"windowScroll",
	"consoleErrors",
	"axeOther",
	"rowHeights",
	"boxBlocks",
	"facts",
];

/** The keyboard walks design-matrix.spec.ts takes. */
const WALKS = ["home", "add-project"];

/** What one shot lacks. Rows are pointed at only where the shot loaded its page, from 768 px up. */
function absentIn(m) {
	const out = LISTS.filter((f) => !Array.isArray(m[f]));
	if (!m.looks || typeof m.looks !== "object") out.push("looks");
	if (!Number.isFinite(m.controls)) out.push("controls");
	if (!(m.viewport?.width > 0)) out.push("viewport");
	else if (
		m.viewport.width >= 768 &&
		"firstContentMs" in m &&
		!Array.isArray(m.hoverShifts)
	)
		out.push("hoverShifts");
	return out;
}

/** Each measurement a run lacks, with the shots that lack it: an absent one is not clean. */
export function unmeasured({ report, walk }) {
	const by = new Map();
	for (const [state, m] of Object.entries(report))
		for (const field of absentIn(m))
			by.set(field, [...(by.get(field) ?? []), state]);
	return [
		...[...by].map(
			([field, states]) =>
				`${field} on ${states.slice(0, 3).join(", ")}${states.length > 3 ? ` and ${states.length - 3} more` : ""}`,
		),
		...WALKS.filter((w) => !walk[w]?.length).map((w) => `keyboard walk ${w}`),
	];
}

const NO_ROW_MARK = "no thread-row-wrap";

/** What is wrong on one shot, by rule. Every state is held to none, whatever it had before. */
export function faultsOf(state, m) {
	return {
		contrast: m.contrast.map((c) => `${c.ratio} ${c.text}`),
		smallTargets: m.smallTargets.map((t) => `${t.name} ${t.w}x${t.h}`),
		tapOverlaps: m.tapOverlaps,
		clipped: m.clipped,
		// The phone composer's chip row scrolls sideways on purpose.
		sideways: m.sideways.filter((s) => !s.startsWith("composer-chips")),
		// A phone page scrolls its document; `/_design` is a dev gallery of every state on one page.
		windowScroll:
			m.viewport.width >= WINDOW_SCROLL_FROM &&
			!state.startsWith("design-gallery")
				? m.windowScroll
				: [],
		// Failed requests are staged by the matrix itself, so only an uncaught error is a fault.
		pageErrors: m.consoleErrors.filter((e) => e.startsWith("pageerror:")),
		axe: m.axeOther,
		hoverShifts: m.hoverShifts ?? [],
		stateLooks: Object.entries(m.looks)
			.filter(([, colours]) => colours.length > 1)
			.map(([name, colours]) => `${name}: ${colours.join(", ")}`),
		// The height of a row without its mark was never read.
		rowMarks: m.rowHeights.filter((r) => r.includes(NO_ROW_MARK)),
	};
}

/** Each fault of a run as one line: its state, its rule, how many, and the first three. */
export function stateFaults(report) {
	return Object.entries(report).flatMap(([state, m]) =>
		Object.entries(faultsOf(state, m))
			.filter(([, found]) => found.length)
			.map(
				([rule, found]) =>
					`${state} ${rule}: ${found.length}: ${found.slice(0, 3).join("; ")}`,
			),
	);
}

/** Each stop of a keyboard walk that shows no focus. */
export function focusFaults(walk) {
	return Object.entries(walk).flatMap(([name, stops]) =>
		stops
			.filter((s) => s.endsWith("[no focus ring]"))
			.map((s) => `keyboard walk ${name}: ${s}`),
	);
}

/** Shape a run reports and never fails on: how many controls it drew, and lists of uneven rows. */
export function shapeReport(report) {
	const shots = Object.entries(report);
	const uneven = shots
		.map(([state, m]) => [
			state,
			m.rowHeights.filter((r) => !r.includes(NO_ROW_MARK)).length,
		])
		.filter(([, n]) => n > 0);
	const most = shots.reduce((a, b) => (b[1].controls > a[1].controls ? b : a));
	return [
		`report only: ${shots.length} states, at most ${most[1].controls} controls (${most[0]})`,
		...uneven.map(
			([state, n]) => `report only: ${state} uneven row heights: ${n}`,
		),
	];
}

/** Each state drawn in one colour on one page and in another on a second, in the same theme. */
export function lookFaults(report) {
	const first = {};
	const out = new Set();
	for (const [shot, m] of Object.entries(report)) {
		const theme = shot.endsWith("-light") ? "light" : "dark";
		for (const [state, colours] of Object.entries(m.looks ?? {})) {
			// Two colours on one page are that page's `stateLooks`.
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
