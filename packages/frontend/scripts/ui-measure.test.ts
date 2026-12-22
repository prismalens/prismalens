// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { boxFaults, measures, shapeFaults } from "./ui-measure.mjs";

const shot = (over: object) => ({
	contrast: [],
	smallTargets: [],
	clipped: [],
	consoleErrors: [],
	axeOther: [],
	...over,
});

function run(report: object) {
	const dir = mkdtempSync(join(tmpdir(), "ui-measure-"));
	writeFileSync(join(dir, "matrix.json"), JSON.stringify({ report }));
	return measures(dir) as Record<string, object>;
}

describe("the constant-shape counts", () => {
	it("counts row heights past the first, moved titles and states with two looks", () => {
		const { good, broken } = run({
			good: shot({ rowHeights: ["50 px: a"], hoverShifts: [], stateLooks: [] }),
			broken: shot({
				rowHeights: ["50 px: a", "70 px: b", "32 px: c"],
				hoverShifts: ["a: moved 0 px, width -40 px"],
				stateLooks: ["question: red / amber"],
			}),
		});
		expect(good).toMatchObject({ rowHeights: 0, hoverShifts: 0, stateLooks: 0 });
		expect(broken).toMatchObject({ rowHeights: 2, hoverShifts: 1, stateLooks: 1 });
	});

	it("counts rows nothing can read the height of as one more fault", () => {
		const { bare } = run({
			bare: shot({ rowHeights: ["20 px: a"], unwrappedRows: 34 }),
		});
		expect(bare).toMatchObject({ rowHeights: 1 });
	});

	it("fails a state over its ceiling, and holds a state with no ceiling at 0", () => {
		const state = (rowHeights: number) => ({
			rowHeights,
			hoverShifts: 0,
			stateLooks: 0,
		});
		const shape = { waiting: { rowHeights: 2 } };
		expect(shapeFaults({ waiting: state(2), rows: state(0) }, shape)).toEqual([]);
		expect(shapeFaults({ waiting: state(3), rows: state(1) }, shape)).toEqual([
			"waiting rowHeights: 2 -> 3",
			"rows rowHeights: 0 -> 1",
		]);
	});

	it("names the shot whose box has other blocks, and passes over a page with no box", () => {
		const box = (...boxBlocks: string[]) => shot({ boxBlocks });
		expect(
			boxFaults({
				home: box(),
				one: box("workspace", "code"),
				two: box("workspace", "code"),
			}),
		).toEqual([]);
		expect(
			boxFaults({
				one: box("workspace", "code"),
				two: box("code", "workspace"),
			}),
		).toEqual(["two box: code, workspace, but one has workspace, code"]);
	});
});
