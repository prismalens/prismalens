// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRoots } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { notOpenedLine, openingLine } from "./opening";

const root = (
	name: string,
	over: Partial<ThreadRoots["roots"][number]> = {},
): ThreadRoots["roots"][number] => ({
	memberId: name,
	name,
	path: `/work/${name}`,
	skipped: null,
	failure: null,
	state: null,
	...over,
});

describe("openingLine", () => {
	it("says how many are ready and where each opening repository is", () => {
		expect(
			openingLine([
				root("api", { state: "open" }),
				root("web", { state: "opening" }),
				root("lib", { state: "waiting" }),
				root("docs", { state: "failed" }),
				root("old", { skipped: "ignored" }),
			]),
		).toBe(
			"Opening repositories, 1 of 4 ready: api ready, web opening, lib waiting, docs failed",
		);
	});

	it("past 4 repositories names only the ones not ready", () => {
		expect(
			openingLine([
				...["a", "b", "c", "d"].map((n) => root(n, { state: "open" })),
				root("web", { state: "opening" }),
				root("lib", { state: "waiting" }),
			]),
		).toBe(
			"Opening repositories, 4 of 6 ready: web opening, lib waiting",
		);
	});

	it("past 4 repositories left, counts the rest", () => {
		expect(
			openingLine(
				["a", "b", "c", "d", "e", "f"].map((n) =>
					root(n, { state: "waiting" }),
				),
			),
		).toBe(
			"Opening repositories, 0 of 6 ready: a waiting, b waiting, c waiting, d waiting, 2 more",
		);
	});

	it.each([
		["none", []],
		["one", [root("api", { state: "opening" })]],
		[
			"one beside a skipped one",
			[root("api", { state: "open" }), root("old", { skipped: "ignored" })],
		],
	])("is null when %s is opening", (_name, roots) => {
		expect(openingLine(roots)).toBeNull();
	});
});

describe("notOpenedLine", () => {
	it("names every skipped repository with why", () => {
		expect(
			notOpenedLine([
				root("api"),
				root("web", { skipped: "not a Git repository" }),
				root("lib", { skipped: "left out" }),
			]),
		).toBe("Not opened: web (not a Git repository), lib (left out)");
	});

	it("says a shared reason once", () => {
		expect(
			notOpenedLine([
				root("web", { skipped: "too many" }),
				root("lib", { skipped: "gone" }),
				root("docs", { skipped: "too many" }),
			]),
		).toBe("Not opened: web, docs (too many), lib (gone)");
	});

	it("is null when nothing was skipped", () => {
		expect(notOpenedLine([root("api"), root("web")])).toBeNull();
	});
});
