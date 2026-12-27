// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { measures, WINDOW_SCROLL_FROM } from "./scripts/ui-measure.mjs";

// The matrix's counts move with the OS's fonts and scrollbars, so the ceilings hold only where they were measured (#1238).
const budget = JSON.parse(readFileSync("ui-budget.json", "utf8")) as {
	platform?: string;
	states: Record<string, unknown>;
};
const dir = mkdtempSync(join(tmpdir(), "ui-budget-"));
const over = { contrast: [], smallTargets: [], clipped: [], axeOther: [], consoleErrors: [], controls: 999 };
writeFileSync(join(dir, "matrix.json"), JSON.stringify({ report: { "empty-home-1280-dark": over } }));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What rules 22 to 25 measure, all clean. */
const shape = {
	rowHeights: [],
	hoverShifts: [],
	looks: {},
	boxBlocks: [],
	longText: [],
};

/** The checker on a run in `from`, as if on `platform`. */
const check = (platform: string, from = dir) =>
	spawnSync(
		process.execPath,
		[
			"--import",
			`data:text/javascript,Object.defineProperty(process,"platform",{value:"${platform}"})`,
			"scripts/check-ui-budget.mjs",
			from,
		],
		{ encoding: "utf8" },
	);

describe("the ui budget's platform", () => {
	it("names the OS its ceilings were measured on", () => {
		expect(budget.platform).toBe("win32");
	});

	it("fails an over-budget run on that OS", () => {
		const run = check("win32");
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("empty-home-1280-dark controls:");
	});

	it("does not hold a run on another OS to it", () => {
		const run = check("linux");
		expect(run.status).toBe(0);
		expect(run.stdout).toContain("measured on win32; a linux run is not held to it");
	});
});

/** A state of a clean run, measured at `width`. */
const clean = (width: number, windowScroll?: string[]) => ({
	contrast: [],
	smallTargets: [],
	clipped: [],
	axeOther: [],
	consoleErrors: [],
	controls: 0,
	...shape,
	viewport: { width, height: 800 },
	...(windowScroll ? { windowScroll } : {}),
});

describe("a run that did not measure a rule", () => {
	const { rowHeights: _r, hoverShifts: _h, ...old } = clean(1280);
	const from = mkdtempSync(join(tmpdir(), "ui-budget-old-"));
	writeFileSync(
		join(from, "matrix.json"),
		JSON.stringify({ report: { "empty-home-1280-dark": old } }),
	);
	afterAll(() => rmSync(from, { recursive: true, force: true }));

	it("fails the check, naming what is missing", () => {
		const run = check("win32", from);
		expect(run.status).toBe(1);
		expect(run.stdout).toContain(
			"not measured: rowHeights, hoverShifts; take the matrix again with pnpm ui:shots",
		);
	});

	it("is refused as a source of ceilings, before the budget file is written", () => {
		const before = readFileSync("ui-budget.json", "utf8");
		const run = spawnSync(
			process.execPath,
			[join(process.cwd(), "scripts/ui-budget.mjs"), from],
			{ encoding: "utf8", cwd: from },
		);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain(
			"did not measure rowHeights, hoverShifts; take the matrix again with pnpm ui:shots",
		);
		expect(existsSync(join(from, "ui-budget.json"))).toBe(false);
		expect(readFileSync("ui-budget.json", "utf8")).toBe(before);
	});
});

describe("the ui budget's window scroll (rule 20)", () => {
	const scrolled = ["document 1280x1900 in 1280x800"];
	const runDirs: string[] = [];
	/** A matrix.json holding `report`, in a directory the suite removes. */
	const matrixOf = (report: Record<string, unknown>) => {
		const from = mkdtempSync(join(tmpdir(), "ui-budget-scroll-"));
		runDirs.push(from);
		writeFileSync(join(from, "matrix.json"), JSON.stringify({ report }));
		return from;
	};
	/** A complete clean run, every state the budget holds, with `scroll` set on `state`. */
	const run = (
		state: string,
		scroll: string[],
		unlisted: Record<string, unknown> = {},
	) =>
		matrixOf({
			...Object.fromEntries(
				Object.keys(budget.states).map((name) => [
					name,
					clean(
						Number(/-(\d+)-/.exec(name)?.[1]),
						name === state ? scroll : undefined,
					),
				]),
			),
			...unlisted,
		});
	afterAll(() => {
		for (const d of runDirs) rmSync(d, { recursive: true, force: true });
	});

	it("counts a state's window scroll from 768 wide up and never below", () => {
		expect(WINDOW_SCROLL_FROM).toBe(768);
		const now = measures(
			matrixOf({
				"a-1280": clean(1280, [...scrolled, "dialog"]),
				"a-768": clean(768, scrolled),
				"a-767": clean(767, scrolled),
				"a-390": clean(390, scrolled),
				"a-none": clean(1280),
			}),
		);
		expect(
			Object.fromEntries(
				Object.entries(now).map(([state, m]) => [state, m.windowScroll]),
			),
		).toEqual({ "a-1280": 2, "a-768": 1, "a-767": 0, "a-390": 0, "a-none": 0 });
	});

	it("never counts the /_design catalogue's design-gallery states, at any width, and counts a state that only contains the name", () => {
		const now = measures(
			matrixOf({
				"design-gallery-1280-dark": clean(1280, scrolled),
				"design-gallery-768-light": clean(768, scrolled),
				"x-design-gallery-1280": clean(1280, scrolled),
				"home-1280-dark": clean(1280, scrolled),
			}),
		);
		expect(
			Object.fromEntries(
				Object.entries(now).map(([state, m]) => [state, m.windowScroll]),
			),
		).toEqual({
			"design-gallery-1280-dark": 0,
			"design-gallery-768-light": 0,
			"x-design-gallery-1280": 1,
			"home-1280-dark": 1,
		});
	});

	it("fails a 1280-wide state that scrolls as a whole, naming the state and its rise from 0", () => {
		const result = check("win32", run("empty-home-1280-dark", scrolled));
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("empty-home-1280-dark windowScroll: 0 -> 1\n");
	});

	it("fails a 768-wide state that scrolls as a whole, the desktop shell's first width", () => {
		const result = check("win32", run("empty-home-768-dark", scrolled));
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("empty-home-768-dark windowScroll: 0 -> 1\n");
	});

	it("passes a 390-wide state that scrolls as a whole: a phone page scrolls its document", () => {
		const result = check("win32", run("empty-home-390-dark", scrolled));
		expect(result.stdout).toContain("ui budget: pass");
		expect(result.status).toBe(0);
	});

	it("passes a clean run: a field the budget lacks is a ceiling of 0, and 0 holds", () => {
		const result = check("win32", run("empty-home-1280-dark", []));
		expect(result.stdout).toContain("ui budget: pass");
		expect(result.status).toBe(0);
	});

	it("fails a state with no row in the budget that scrolls as a whole, from a ceiling of 0", () => {
		expect("add-project-1280-dark" in budget.states).toBe(false);
		const result = check(
			"win32",
			run("", [], { "add-project-1280-dark": clean(1280, scrolled) }),
		);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("add-project-1280-dark windowScroll: 0 -> 1\n");
	});

	it("holds only window scroll on a state with no row: its other counts still pass", () => {
		expect("add-project-1280-dark" in budget.states).toBe(false);
		const result = check(
			"win32",
			run("", [], {
				"add-project-1280-dark": { ...clean(1280), controls: 999 },
			}),
		);
		expect(result.stdout).toContain("ui budget: pass");
		expect(result.status).toBe(0);
	});
});
