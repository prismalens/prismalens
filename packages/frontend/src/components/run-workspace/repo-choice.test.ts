// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectSettings } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { checkoutLine, firstRoots, repoRows, repoSummary } from "./repo-choice";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const member = (n: number, path: string, over: Partial<ProjectSettings["members"][number]> = {}) => ({
	id: uuid(n),
	path,
	relative: path.split("/").pop() ?? "",
	added: false,
	ignored: false,
	missing: false,
	destination: path.split("/").pop() ?? "",
	override: {},
	...over,
});
const settings = (members: ProjectSettings["members"], lastRoots: string[] | null = null) =>
	({ members, lastRoots, grouped: true }) as unknown as ProjectSettings;

describe("repoRows", () => {
	it("drops ignored repositories and names two api clones by their parent folder", () => {
		const rows = repoRows(
			settings([
				member(1, "C:/north/web/api"),
				member(2, "C:/north/mobile/api"),
				member(3, "C:/north/docs", { ignored: true }),
				member(4, "C:/north/shop", { missing: true }),
			]),
		);
		expect(rows).toEqual([
			{ id: uuid(1), name: "web/api", path: "C:/north/web/api", missing: false },
			{ id: uuid(2), name: "mobile/api", path: "C:/north/mobile/api", missing: false },
			{ id: uuid(4), name: "shop", path: "C:/north/shop", missing: true },
		]);
	});
});

describe("firstRoots", () => {
	it("selects every repository on this computer the first time when there are at most eight", () => {
		const s = settings([
			member(1, "C:/n/a"),
			member(2, "C:/n/b", { missing: true }),
			member(3, "C:/n/c"),
		]);
		expect(firstRoots(s)).toEqual([uuid(1), uuid(3)]);
	});

	it("selects none the first time when more than eight are on this computer", () => {
		const s = settings(Array.from({ length: 9 }, (_, i) => member(i + 1, `C:/n/r${i}`)));
		expect(firstRoots(s)).toEqual([]);
	});

	it("keeps the last selection in project order, missing ones included, and never adds new repositories", () => {
		const s = settings(
			[member(1, "C:/n/a"), member(2, "C:/n/b", { missing: true }), member(3, "C:/n/c"), member(4, "C:/n/new")],
			[uuid(3), uuid(2), uuid(9)],
		);
		expect(firstRoots(s)).toEqual([uuid(2), uuid(3)]);
	});
});

describe("repoSummary", () => {
	const rows = repoRows(settings([member(1, "C:/n/storefront"), member(2, "C:/n/checkout-api"), member(3, "C:/n/mobile")]));
	it.each([
		[[], "No repositories"],
		[[uuid(2)], "checkout-api"],
		[[uuid(1), uuid(2)], "storefront, checkout-api"],
		[[uuid(1), uuid(2), uuid(3)], "3 repositories"],
	])("names %j as %s", (chosen, text) => {
		expect(repoSummary(rows, chosen)).toBe(text);
	});

	it.each([
		[{ [uuid(2)]: "fix/cart" }, [uuid(1), uuid(2)], "storefront, checkout-api from fix/cart"],
		[{ [uuid(2)]: "fix/cart" }, [uuid(1), uuid(2), uuid(3)], "3 repositories, some from fix/cart"],
		[{ [uuid(1)]: "a", [uuid(2)]: "b" }, [uuid(1), uuid(2), uuid(3)], "3 repositories, from several branches"],
	])("names the starting branches %j of %j as %s", (bases, chosen, text) => {
		expect(repoSummary(rows, chosen, bases)).toBe(text);
	});
});

describe("checkoutLine", () => {
	const state = (current: string | null, staged: number, unstaged: number, untracked: number) => ({
		current,
		branches: [],
		changes: { staged, unstaged, untracked },
	});
	it.each([
		[state("main", 0, 0, 0), "main · no changes"],
		[state("main", 0, 2, 0), "main · 2 unstaged"],
		[state(null, 1, 0, 4), "Detached · 1 staged, 4 untracked"],
	])("reads %j as %s", (s, text) => {
		expect(checkoutLine(s)).toBe(text);
	});
});
