// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { WINDOW_SCROLL_FROM } from "./scripts/ui-measure.mjs";

const { states } = JSON.parse(readFileSync("ui-budget.json", "utf8")) as {
	states: string[];
};
const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Shot = Record<string, unknown>;

/** A shot with every measurement taken and nothing wrong. */
const clean = (width: number, over: Shot = {}): Shot => ({
	contrast: [],
	smallTargets: [],
	tapOverlaps: [],
	clipped: [],
	sideways: [],
	windowScroll: [],
	consoleErrors: [],
	axeOther: [],
	rowHeights: [],
	hoverShifts: [],
	looks: {},
	boxBlocks: [],
	facts: [],
	controls: 10,
	firstContentMs: 100,
	viewport: { width, height: 800 },
	...over,
});

const WALK = { home: ["Send"], "add-project": ["Browse"] };

/** A directory holding a run of every listed state, clean but for `over`. */
function runOf(over: Record<string, Shot | undefined> = {}, walk: object = WALK) {
	const report: Record<string, Shot | undefined> = Object.fromEntries(
		states.map((s) => [s, clean(Number(/-(\d+)(?:x\d+)?-\w+$/.exec(s)?.[1]))]),
	);
	for (const [state, shot] of Object.entries(over))
		report[state] = shot && { ...report[state], ...shot };
	const dir = mkdtempSync(join(tmpdir(), "ui-budget-"));
	dirs.push(dir);
	writeFileSync(join(dir, "matrix.json"), JSON.stringify({ report, walk }));
	return dir;
}

const script = (name: string, dir: string, cwd = process.cwd()) =>
	spawnSync(
		process.execPath,
		[join(process.cwd(), "scripts", name), dir],
		{ encoding: "utf8", cwd },
	);

/** The check's exit code and what it failed on. */
function check(dir: string) {
	const { status, stdout, stderr } = script("check-ui-budget.mjs", dir);
	expect(stderr).toBe("");
	const lines = stdout.trimEnd().split(/\r?\n/);
	return {
		status,
		reported: lines.filter((l) => l.startsWith("report only: ")),
		said: lines.filter((l) => !l.startsWith("report only: ")),
	};
}

const HOME = "empty-home-1280-dark";
const PHONE = "empty-home-390-dark";

describe("the ui check", () => {
	it("passes a clean run and reports its size", () => {
		expect(check(runOf())).toEqual({
			status: 0,
			reported: [
				`report only: ${states.length} states, at most 10 controls (${states[0]})`,
			],
			said: ["ui check: pass"],
		});
	});

	it("passes any number of controls and uneven rows, and reports both", () => {
		expect(
			check(
				runOf({
					[HOME]: {
						controls: 999,
						rowHeights: ["Devices: 64 px beside 50 px: Phone"],
					},
				}),
			),
		).toEqual({
			status: 0,
			reported: [
				`report only: ${states.length} states, at most 999 controls (${HOME})`,
				`report only: ${HOME} uneven row heights: 1`,
			],
			said: ["ui check: pass"],
		});
	});

	it.each([
		["low contrast", { contrast: [{ ratio: "2.1", text: "<p>" }] }, "contrast: 1: 2.1 <p>"],
		["a small target", { smallTargets: [{ name: "Answer", w: 70, h: 20 }] }, "smallTargets: 1: Answer 70x20"],
		["overlapping tap areas", { tapOverlaps: ["Copy / Fork 10x48"] }, "tapOverlaps: 1: Copy / Fork 10x48"],
		["clipped text", { clipped: ["checkout-api"] }, "clipped: 1: checkout-api"],
		["sideways scroll", { sideways: ["document scrolls 9 px sideways"] }, "sideways: 1: document scrolls 9 px sideways"],
		["window scroll", { windowScroll: ["document scrolls 9 px down"] }, "windowScroll: 1: document scrolls 9 px down"],
		["an uncaught error", { consoleErrors: ["pageerror: x is not a function"] }, "pageErrors: 1: pageerror: x is not a function"],
		["another axe finding", { axeOther: ["list (1): <ol>"] }, "axe: 1: list (1): <ol>"],
		["a title that moves under the pointer", { hoverShifts: ["Draft: covered"] }, "hoverShifts: 1: Draft: covered"],
		["one state in two colours", { looks: { failed: ["red", "pink"] } }, "stateLooks: 1: failed: red, pink"],
		["a row whose height was not read", { rowHeights: ["threads: no thread-row-wrap: Draft"] }, "rowMarks: 1: threads: no thread-row-wrap: Draft"],
	])("fails %s", (_name, shot, line) => {
		const { status, said } = check(runOf({ [HOME]: shot }));
		expect({ status, said }).toEqual({ status: 1, said: [`${HOME} ${line}`] });
	});

	it("holds a state ui-budget.json does not list to the same rules", () => {
		const extra = "new-dialog-1280-dark";
		expect(states).not.toContain(extra);
		const { status, said } = check(
			runOf({ [extra]: clean(1280, { clipped: ["cut"] }) }),
		);
		expect({ status, said }).toEqual({
			status: 1,
			said: [`${extra} clipped: 1: cut`],
		});
	});

	it("fails a keyboard stop with no focus ring", () => {
		const { status, said } = check(
			runOf({}, { ...WALK, home: ["Send", "Settings [no focus ring]"] }),
		);
		expect({ status, said }).toEqual({
			status: 1,
			said: ["keyboard walk home: Settings [no focus ring]"],
		});
	});

	it("passes the chip row's own scroll and a request the matrix failed on purpose", () => {
		const { status, said } = check(
			runOf({
				[PHONE]: {
					sideways: ["composer-chips scrolls 40 px sideways"],
					consoleErrors: ["Failed to load resource: net::ERR_FAILED"],
				},
			}),
		);
		expect({ status, said }).toEqual({ status: 0, said: ["ui check: pass"] });
	});
});

describe("the ui check's window scroll (rule 20)", () => {
	const scrolled = { windowScroll: ["document scrolls 9 px down"] };

	it("holds from 768 wide up and never below", () => {
		expect(WINDOW_SCROLL_FROM).toBe(768);
		const { status, said } = check(
			runOf({
				"a-768-dark": clean(768, scrolled),
				"a-767-dark": clean(767, scrolled),
				[PHONE]: scrolled,
			}),
		);
		expect({ status, said }).toEqual({
			status: 1,
			said: ["a-768-dark windowScroll: 1: document scrolls 9 px down"],
		});
	});

	it("leaves out the /_design catalogue, and holds a state that only contains its name", () => {
		const { status, said } = check(
			runOf({
				"design-gallery-1280-dark": scrolled,
				"x-design-gallery-1280-dark": clean(1280, scrolled),
			}),
		);
		expect({ status, said }).toEqual({
			status: 1,
			said: [
				"x-design-gallery-1280-dark windowScroll: 1: document scrolls 9 px down",
			],
		});
	});
});

describe("a run with a measurement missing", () => {
	it("fails when a listed state was not shot", () => {
		const { status, said } = check(runOf({ [HOME]: undefined }));
		expect({ status, said }).toEqual({
			status: 1,
			said: [`states not measured: ${HOME}`],
		});
	});

	it("fails an empty run, naming every state and both keyboard walks", () => {
		const dir = mkdtempSync(join(tmpdir(), "ui-budget-"));
		dirs.push(dir);
		writeFileSync(join(dir, "matrix.json"), "{}");
		const { status, said } = check(dir);
		expect({ status, said }).toEqual({
			status: 1,
			said: [
				`states not measured: ${states.join(", ")}`,
				"not measured: keyboard walk home; keyboard walk add-project; take the matrix again with pnpm ui:shots",
			],
		});
	});

	it.each([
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
		"looks",
		"controls",
		"viewport",
		"hoverShifts",
	])("fails when one shot lacks %s", (field) => {
		const { status, said } = check(runOf({ [HOME]: { [field]: undefined } }));
		expect({ status, said }).toEqual({
			status: 1,
			said: [
				`not measured: ${field} on ${HOME}; take the matrix again with pnpm ui:shots`,
			],
		});
	});

	it("asks for hover only where the shot loaded its page on a desktop width", () => {
		const { status, said } = check(
			runOf({
				[HOME]: { hoverShifts: undefined, firstContentMs: undefined },
				[PHONE]: { hoverShifts: undefined },
			}),
		);
		expect({ status, said }).toEqual({ status: 0, said: ["ui check: pass"] });
	});
});

describe("ui-budget.mjs", () => {
	it("refuses a run with a measurement missing and writes nothing", () => {
		const dir = runOf({ [HOME]: { clipped: undefined } });
		const run = script("ui-budget.mjs", dir, dir);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain(
			`did not measure clipped on ${HOME}; take the matrix again with pnpm ui:shots`,
		);
		expect(existsSync(join(dir, "ui-budget.json"))).toBe(false);
	});

	it("refuses a run that measured no state and writes nothing", () => {
		const dir = runOf();
		writeFileSync(
			join(dir, "matrix.json"),
			JSON.stringify({ report: {}, walk: WALK }),
		);
		const run = script("ui-budget.mjs", dir, dir);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain(
			"did not measure any state; take the matrix again with pnpm ui:shots",
		);
		expect(existsSync(join(dir, "ui-budget.json"))).toBe(false);
	});

	it("writes the run's states and names each it no longer requires", () => {
		const dir = runOf();
		writeFileSync(
			join(dir, "ui-budget.json"),
			JSON.stringify({ $comment: "why", states: ["gone-1280-dark"] }),
		);
		const run = script("ui-budget.mjs", dir, dir);
		expect(run.status).toBe(0);
		expect(run.stdout).toBe(
			`no longer required: gone-1280-dark\n${states.length} states written to ui-budget.json\n`,
		);
		expect(
			JSON.parse(readFileSync(join(dir, "ui-budget.json"), "utf8")),
		).toEqual({ $comment: "why", states });
	});
});
