// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type FindView, keepPainted, paintHighlights } from "./find-highlight";

const marks = new Map<string, unknown>();

beforeEach(() => {
	marks.clear();
	vi.stubGlobal("CSS", { highlights: marks });
	vi.stubGlobal(
		"Highlight",
		class {
			ranges: Range[];
			priority = 0;
			constructor(...ranges: Range[]) {
				this.ranges = ranges;
			}
			add(r: Range) {
				this.ranges.push(r);
			}
		},
	);
});
afterEach(() => vi.unstubAllGlobals());

const box = () => {
	const root = document.createElement("div");
	root.innerHTML = '<p data-at="main.1">pool exhausted</p>';
	return root;
};
const open: FindView = {
	open: true,
	query: "pool",
	caseSensitive: false,
	hits: [["main.1", 1]],
	current: null,
};
const painted = async () => {
	await import("./find-paint");
	await new Promise((r) => setTimeout(r));
	return [...marks.keys()];
};

it("marks the hits in the rows on screen", async () => {
	paintHighlights(box(), open);
	expect(await painted()).toEqual(["pl-find"]);
});

it("leaves no mark when find closes before its painter has loaded", async () => {
	const root = box();
	paintHighlights(root, open);
	paintHighlights(root, { ...open, open: false });
	expect(await painted()).toEqual([]);
});

it("marks a hit in a row that opens while find is open, and none once find closes", async () => {
	const root = document.createElement("div");
	root.innerHTML = '<p data-at="main.1">3 steps</p>';
	const stop = keepPainted(root, open);
	const hits = () =>
		(marks.get("pl-find") as { ranges: Range[] } | undefined)?.ranges.map(
			String,
		);
	await painted();
	expect(hits()).toEqual([]);
	const step = document.createElement("div");
	step.textContent = "pool exhausted";
	root.firstElementChild?.append(step);
	await painted();
	expect(hits()).toEqual(["pool"]);
	stop();
	expect(await painted()).toEqual([]);
	step.append(" again, pool");
	expect(await painted()).toEqual([]);
});
