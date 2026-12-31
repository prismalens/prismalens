// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type DockNode,
	EMPTY_LAYOUT,
	LAYOUTS_KEPT,
	layoutOf,
	type PanelLayout,
	readLayout,
	writeLayout,
} from "./panel-layout";

const changes = { id: "c", type: "changes" };
const files = { id: "f", type: "files" };
const browser = { id: "b", type: "browser" };

const withDock = (tabs: unknown[], root: unknown) => ({
	v: 1,
	tabs,
	dock: { across: true, width: 800, height: 600, root },
});

const dockOf = (root: DockNode) => ({
	across: true,
	width: 800,
	height: 600,
	root,
});

describe("layoutOf: the tabs", () => {
	it.each([
		["null", null],
		["a string", "layout"],
		["a number", 1],
		["an array", []],
		["a wrong version", { v: 2, tabs: [changes], dock: null }],
		["no version", { tabs: [changes], dock: null }],
		["no tabs array", { v: 1, dock: null }],
		["tabs that are not an array", { v: 1, tabs: {}, dock: null }],
	])("reads %s as the empty layout", (_, raw) => {
		expect(layoutOf(raw)).toEqual({ v: 1, tabs: [], dock: null });
	});

	it("drops an unknown type, a tab with no id and a keyed type with no key", () => {
		const raw = {
			v: 1,
			tabs: [
				{ id: "u", type: "nonsense" },
				{ type: "changes" },
				{ id: "", type: "changes" },
				{ id: "k1", type: "file" },
				{ id: "k2", type: "pull-request", key: "" },
				{ id: "k3", type: "sub-agent" },
				changes,
				{ id: "k4", type: "file", key: "repo:a.ts" },
			],
		};
		expect(layoutOf(raw).tabs).toEqual([
			{ id: "c", type: "changes" },
			{ id: "k4", type: "file", key: "repo:a.ts" },
		]);
	});

	it("keeps the first of two tabs with one id", () => {
		const raw = {
			v: 1,
			tabs: [changes, { id: "c", type: "files" }, browser],
		};
		expect(layoutOf(raw).tabs).toEqual([
			{ id: "c", type: "changes" },
			{ id: "b", type: "browser" },
		]);
	});

	it("drops a key on a type that has only one", () => {
		const raw = { v: 1, tabs: [{ ...changes, key: "x" }] };
		expect(layoutOf(raw).tabs).toStrictEqual([{ id: "c", type: "changes" }]);
	});

	it("keeps temporary only on types that allow it", () => {
		const raw = {
			v: 1,
			tabs: [
				{ id: "1", type: "file", key: "r:a", temporary: true },
				{ id: "2", type: "pull-request", key: "7", temporary: true },
				{ id: "3", type: "sub-agent", key: "s", temporary: true },
				{ ...changes, temporary: true },
			],
		};
		expect(layoutOf(raw).tabs).toStrictEqual([
			{ id: "1", type: "file", key: "r:a", temporary: true },
			{ id: "2", type: "pull-request", key: "7", temporary: true },
			{ id: "3", type: "sub-agent", key: "s", temporary: true },
			{ id: "c", type: "changes" },
		]);
	});
});

describe("layoutOf: the places", () => {
	it("drops a placed id that has no tab", () => {
		const raw = withDock([changes], {
			size: 1,
			tabs: ["gone", "c"],
			shown: "c",
		});
		expect(layoutOf(raw).dock).toEqual(
			dockOf({ size: 1, tabs: ["c"], shown: "c" }),
		);
	});

	it("counts an id placed twice once, in its first place", () => {
		const raw = withDock([changes, files], {
			size: 1,
			split: [
				{ size: 1, tabs: ["c", "c"], shown: "c" },
				{ size: 2, tabs: ["c", "f"], shown: "f" },
			],
		});
		expect(layoutOf(raw).dock).toEqual(
			dockOf({
				size: 1,
				split: [
					{ size: 1, tabs: ["c"], shown: "c" },
					{ size: 2, tabs: ["f"], shown: "f" },
				],
			}),
		);
	});

	it("removes an emptied group and an emptied split", () => {
		const raw = withDock([changes], {
			size: 1,
			split: [
				{ size: 1, tabs: ["c"], shown: "c" },
				{ size: 2, tabs: ["x"], shown: "x" },
				{ size: 3, split: [{ size: 1, tabs: ["y"], shown: "y" }] },
			],
		});
		expect(layoutOf(raw).dock).toEqual(
			dockOf({ size: 1, split: [{ size: 1, tabs: ["c"], shown: "c" }] }),
		);
	});

	it("shows the group's first tab when the shown one is not in it", () => {
		const raw = withDock([changes, files], {
			size: 1,
			tabs: ["f", "c"],
			shown: "gone",
		});
		expect(layoutOf(raw).dock).toEqual(
			dockOf({ size: 1, tabs: ["f", "c"], shown: "f" }),
		);
	});

	it("puts a tab with no place at the end of the first group", () => {
		const raw = withDock([browser, changes, files], {
			size: 1,
			split: [
				{ size: 1, tabs: ["c"], shown: "c" },
				{ size: 1, tabs: ["f"], shown: "f" },
			],
		});
		expect(layoutOf(raw).dock).toEqual(
			dockOf({
				size: 1,
				split: [
					{ size: 1, tabs: ["c", "b"], shown: "c" },
					{ size: 1, tabs: ["f"], shown: "f" },
				],
			}),
		);
	});

	it("puts a tab with no place at the end of the first group when it is nested", () => {
		const raw = withDock([browser, changes, files], {
			size: 1,
			split: [
				{ size: 1, split: [{ size: 4, tabs: ["c"], shown: "c" }] },
				{ size: 1, tabs: ["f"], shown: "f" },
			],
		});
		expect(layoutOf(raw).dock).toEqual(
			dockOf({
				size: 1,
				split: [
					{ size: 1, split: [{ size: 4, tabs: ["c", "b"], shown: "c" }] },
					{ size: 1, tabs: ["f"], shown: "f" },
				],
			}),
		);
	});

	const root = { size: 1, tabs: ["c"], shown: "c" };
	it.each([
		["no usable place", { width: 800, height: 600, root: null }],
		[
			"only places without tabs",
			{
				width: 800,
				height: 600,
				root: { size: 1, tabs: ["x"], shown: "x" },
			},
		],
		["no width", { height: 600, root }],
		["no height", { width: 800, root }],
		["a width of zero", { width: 0, height: 600, root }],
		["a height of zero", { width: 800, height: 0, root }],
		["a negative width", { width: -1, height: 600, root }],
		["a negative height", { width: 800, height: -1, root }],
	])("has no dock and keeps every tab with %s", (_, dock) => {
		expect(layoutOf({ v: 1, tabs: [changes, files], dock })).toEqual({
			v: 1,
			tabs: [
				{ id: "c", type: "changes" },
				{ id: "f", type: "files" },
			],
			dock: null,
		});
	});

	it("does not keep extra fields of the raw dock", () => {
		const raw = {
			v: 1,
			tabs: [changes],
			dock: {
				across: false,
				width: 800,
				height: 600,
				root: { size: 1, tabs: ["c"], shown: "c" },
				maximizedNode: "c",
			},
		};
		expect(layoutOf(raw).dock).toStrictEqual({
			across: false,
			width: 800,
			height: 600,
			root: { size: 1, tabs: ["c"], shown: "c" },
		});
	});
});

describe("layoutOf: the tab in use", () => {
	const places = dockOf({ size: 1, tabs: ["c", "f"], shown: "c" });
	const rows = [
		["without a dock", null],
		["with a dock", places],
	] as const;

	it.each(rows)("keeps the id of a tab %s", (_, dock) => {
		const raw = { v: 1, tabs: [changes, files], dock, active: "f" };
		expect(layoutOf(raw)).toEqual(raw);
	});

	it.each(rows)("drops an id no tab has %s", (_, dock) => {
		const raw = { v: 1, tabs: [changes, files], dock, active: "gone" };
		expect(layoutOf(raw)).toStrictEqual({
			v: 1,
			tabs: [changes, files],
			dock,
		});
	});

	it("survives a write and a read", () => {
		const kept = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => kept.get(k) ?? null,
			setItem: (k: string, v: string) => kept.set(k, v),
			removeItem: (k: string) => kept.delete(k),
		});
		writeLayout("t1", {
			v: 1,
			tabs: [
				{ id: "c", type: "changes" },
				{ id: "f", type: "files" },
			],
			dock: places,
			active: "f",
		});
		expect(readLayout("t1").active).toBe("f");
		vi.unstubAllGlobals();
	});
});

describe("writeLayout and readLayout", () => {
	let store: Map<string, string>;

	beforeEach(() => {
		store = new Map();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => {
				store.set(k, v);
			},
			removeItem: (k: string) => {
				store.delete(k);
			},
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const one = (id: string): PanelLayout => ({
		v: 1,
		tabs: [{ id, type: "changes" }],
		dock: null,
	});

	it("keeps a split's order, sizes and shown tabs, separately for each thread", () => {
		const layout: PanelLayout = {
			v: 1,
			tabs: [
				{ id: "c", type: "changes" },
				{ id: "f", type: "files" },
				{ id: "b", type: "browser" },
			],
			dock: dockOf({
				size: 1,
				split: [
					{ size: 3, tabs: ["f", "c"], shown: "c" },
					{ size: 7, tabs: ["b"], shown: "b" },
				],
			}),
		};
		writeLayout("t1", layout);
		writeLayout("t2", one("x"));
		expect(readLayout("t1")).toEqual(layout);
		expect(readLayout("t2")).toEqual(one("x"));
	});

	it("reads a thread with no layout as empty", () => {
		writeLayout("t1", one("x"));
		expect(readLayout("t2")).toEqual(EMPTY_LAYOUT);
	});

	it("reads unparsable stored text as empty", () => {
		writeLayout("t1", one("x"));
		for (const key of store.keys()) store.set(key, "{not json");
		expect(readLayout("t1")).toEqual({ v: 1, tabs: [], dock: null });
	});

	it("throws from neither read nor write when storage throws", () => {
		const refuse = () => {
			throw new Error("refused");
		};
		vi.stubGlobal("localStorage", {
			getItem: refuse,
			setItem: refuse,
			removeItem: refuse,
		});
		expect(() => writeLayout("t1", one("x"))).not.toThrow();
		expect(readLayout("t1")).toEqual({ v: 1, tabs: [], dock: null });
	});

	const fill = () => {
		for (let i = 0; i < 200; i++) writeLayout(`t${i}`, one(`x${i}`));
	};

	it("keeps 200 threads and drops the oldest at the 201st", () => {
		expect(LAYOUTS_KEPT).toBe(200);
		fill();
		expect(readLayout("t0")).toEqual(one("x0"));
		writeLayout("t200", one("x200"));
		expect(readLayout("t0")).toEqual(EMPTY_LAYOUT);
		expect(readLayout("t1")).toEqual(one("x1"));
		expect(readLayout("t200")).toEqual(one("x200"));
	});

	it("keeps an old thread that is written again", () => {
		fill();
		writeLayout("t0", one("again"));
		writeLayout("t200", one("x200"));
		expect(readLayout("t0")).toEqual(one("again"));
		expect(readLayout("t1")).toEqual(EMPTY_LAYOUT);
		expect(readLayout("t2")).toEqual(one("x2"));
	});
});
