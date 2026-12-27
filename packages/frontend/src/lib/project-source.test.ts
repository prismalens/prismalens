// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowseFoldersResult } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	isGitUrl,
	shownEntries,
	sourceOf,
	splitTyped,
} from "./project-source";

const listing: BrowseFoldersResult = {
	ok: true,
	path: "/code/shop",
	parent: "/code",
	git: false,
	entries: [
		{ name: ".cache", path: "/code/shop/.cache", hidden: true, git: false },
		{ name: "api", path: "/code/shop/api", hidden: false, git: true },
		{ name: "notes", path: "/code/shop/notes", hidden: false, git: false },
	],
	truncated: false,
};

describe("what the Add project dialog shows (#1020)", () => {
	it("lists the folder being typed in, narrowed by the name started", () => {
		expect(splitTyped("/code/shop/no")).toEqual({
			dir: "/code/shop/",
			prefix: "no",
		});
		expect(splitTyped("C:\\code\\")).toEqual({ dir: "C:\\code\\", prefix: "" });
		expect(splitTyped("")).toEqual({ dir: null, prefix: "" });
		expect(shownEntries(listing.ok ? listing.entries : [], "", false).map((e) => e.name)).toEqual(["api", "notes"]);
		expect(shownEntries(listing.ok ? listing.entries : [], ".", false).map((e) => e.name)).toEqual([".cache"]);
		expect(shownEntries(listing.ok ? listing.entries : [], "", true)).toHaveLength(3);
	});

	it("takes an address for a git URL, and a path for none", () => {
		expect(isGitUrl("git@github.com:acme/shop.git")).toBe(true);
		expect(isGitUrl(" https://github.com/acme/shop ")).toBe(true);
		expect(isGitUrl("/code/shop/api")).toBe(false);
		expect(isGitUrl("C:\\code\\shop")).toBe(false);
	});

	it("saves the folder without its trailing separator, but keeps a root", () => {
		expect(sourceOf("/code/shop/")).toBe("/code/shop");
		expect(sourceOf("C:\\code\\")).toBe("C:\\code");
		expect(sourceOf("C:\\")).toBe("C:\\");
		expect(sourceOf("/")).toBe("/");
	});
});
