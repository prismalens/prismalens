// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	changesTo,
	foldersAbove,
	type Listed,
	placeOfRow,
	rowOf,
	rowsOf,
} from "./folder-tree-paths";

const listed = (o: Record<string, [string[], string[]]>): Listed =>
	new Map(
		Object.entries(o).map(([at, [folders, files]]) => [at, { folders, files }]),
	);

describe("rows of a thread's folders", () => {
	it("starts at the folder itself when there is one", () => {
		expect(
			rowsOf(["repo"], listed({ "": [["src"], ["a.md"]], "src/": [[], ["b.ts"]] })),
		).toEqual(["src/", "src/b.ts", "a.md"]);
	});

	it("gives each of several repositories a row, and the shared folder's loose files the top", () => {
		expect(
			rowsOf(["api", "web", "."], listed({ "": [[], ["notes.md"]], "api/": [[], ["x.ts"]] })),
		).toEqual(["api/", "api/x.ts", "web/", "notes.md"]);
	});

	it.each([
		[["repo"], { root: "repo", path: "src/b.ts" }, "src/b.ts"],
		[["api", "web", "."], { root: "web", path: "src/b.ts" }, "web/src/b.ts"],
		[["api", "web", "."], { root: ".", path: "tmp/b.ts" }, "tmp/b.ts"],
	])("in %j, %j is the row %s and back", (roots, place, row) => {
		expect(rowOf(roots, place)).toBe(row);
		expect(placeOfRow(roots, row)).toEqual(place);
	});

	it("reads a root's own row as that root", () => {
		expect(placeOfRow(["api", "web"], "web/")).toEqual({ root: "web", path: "" });
	});

	it("names the folders above a file and above a folder", () => {
		expect(foldersAbove("a/b/c.ts")).toEqual(["a/", "a/b/"]);
		expect(foldersAbove("a/b/")).toEqual(["a/"]);
	});
});

describe("changesTo", () => {
	it("removes a folder once, with all it held, and adds only what is new", () => {
		const shown = new Set(["a/", "a/b/", "a/b/c.ts", "d.ts", "e.ts"]);
		expect(changesTo(shown, ["d.ts", "f/", "f/g.ts"])).toEqual([
			{ type: "remove", path: "a/", recursive: true },
			{ type: "remove", path: "e.ts" },
			{ type: "add", path: "f/" },
			{ type: "add", path: "f/g.ts" },
		]);
	});

	it("says nothing when the disk is as shown", () => {
		expect(changesTo(new Set(["a/", "b.ts"]), ["a/", "b.ts"])).toEqual([]);
	});

	it("replaces a file by a folder of the same name", () => {
		expect(changesTo(new Set(["a"]), ["a/", "a/b.ts"])).toEqual([
			{ type: "remove", path: "a" },
			{ type: "add", path: "a/" },
			{ type: "add", path: "a/b.ts" },
		]);
	});
});
