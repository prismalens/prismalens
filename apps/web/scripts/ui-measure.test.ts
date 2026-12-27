// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	boxFaults,
	lookFaults,
	measures,
	shapeFaults,
	unmeasured,
} from "./ui-measure.mjs";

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
	it("counts odd row heights, moved titles and states with two colours", () => {
		const { good, broken } = run({
			good: shot({ rowHeights: [], hoverShifts: [], looks: { failed: ["red"] } }),
			broken: shot({
				rowHeights: ["threads: 70 px beside 50 px: b", "Devices: 64 px beside 50 px: c"],
				hoverShifts: ["a: moved 0,0 px, width -40 px"],
				looks: { failed: ["red"], question: ["red", "amber"] },
			}),
		});
		expect(good).toMatchObject({ rowHeights: 0, hoverShifts: 0, stateLooks: 0 });
		expect(broken).toMatchObject({ rowHeights: 2, hoverShifts: 1, stateLooks: 1 });
	});

	it("names a state whose colour differs between two pages of one theme, not between themes", () => {
		const page = (colour: string) => shot({ looks: { failed: [colour] } });
		expect(
			lookFaults({
				"home-1280-dark": page("red"),
				"home-1280-light": page("crimson"),
				"thread-1280-dark": page("pink"),
			}),
		).toEqual(["dark failed: red on home-1280-dark, pink on thread-1280-dark"]);
	});

	it("leaves two colours on one page to that page's ceiling", () => {
		const page = (...colours: string[]) => shot({ looks: { failed: colours } });
		const report = {
			"home-1280-dark": page("red", "pink"),
			"thread-1280-dark": page("red"),
			"settings-1280-dark": page("blue"),
		};
		expect(shapeFaults(run(report), { "home-1280-dark": { stateLooks: 1 } })).toEqual([]);
		expect(lookFaults(report)).toEqual([
			"dark failed: red on thread-1280-dark, blue on settings-1280-dark",
		]);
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

	it("names the shot whose box has its blocks in another order, and passes over one with fewer or none", () => {
		const box = (...boxBlocks: string[]) => shot({ boxBlocks });
		expect(
			boxFaults({
				home: box(),
				one: box("workspace", "code"),
				two: box("workspace", "code"),
				chat: box("workspace", "agents"),
				busy: box("workspace", "code", "agents"),
			}),
		).toEqual([]);
		expect(
			boxFaults({
				chat: box("agents", "workspace"),
				one: box("workspace", "code", "agents"),
			}),
		).toEqual([
			"chat box: agents, workspace, but one has workspace, code, agents",
		]);
	});
});

describe("the long explanation count", () => {
	it("counts them in every state, the gallery and a phone included", () => {
		const counts = run({
			"design-gallery-390-dark": shot({ longText: ["a", "b"] }),
			"home-1280-dark": shot({ longText: [] }),
		}) as Record<string, { longText: number }>;
		expect(counts["design-gallery-390-dark"]?.longText).toBe(2);
		expect(counts["home-1280-dark"]?.longText).toBe(0);
	});

	it("names a run that did not measure them", () => {
		const measured = { rowHeights: [], hoverShifts: [], looks: {}, boxBlocks: [] };
		expect(unmeasured({ a: shot(measured) })).toEqual(["longText"]);
		expect(unmeasured({ a: shot({ ...measured, longText: [] }) })).toEqual([]);
	});
});
