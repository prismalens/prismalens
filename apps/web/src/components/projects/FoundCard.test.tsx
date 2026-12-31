// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowseFoldersResult, Repository } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { renderWithApp } from "@/test/render";
import { type Found, FoundCard, foundAt, foundUrl } from "./FoundCard";

type Listing = Extract<BrowseFoldersResult, { ok: true }>;

const listing = (over: Partial<Listing> = {}): Listing => ({
	ok: true,
	path: "/work/shop",
	parent: "/work",
	git: false,
	entries: [],
	truncated: false,
	...over,
});
const dir = (name: string, git: boolean) => ({
	name,
	path: `/work/shop/${name}`,
	git,
	hidden: false,
});
const remote = {
	host: "github.com",
	name: "acme/shop",
	url: "https://github.com/acme/shop",
};
const folder = (url: string, over: Partial<Repository> = {}) =>
	({
		id: "p1",
		sourceKind: "folder",
		url,
		subPath: null,
		...over,
	}) as Repository;

const at = (
	read: BrowseFoldersResult | undefined,
	{
		failed = false,
		typing = false,
		projects = [] as Repository[],
		source = "/work/shop",
	} = {},
) => foundAt(source, read, failed, { typing, projects });

describe("what stands behind a folder", () => {
	it.each([
		[
			"a repository that has been pushed",
			listing({
				git: true,
				place: { state: "here", branch: "main", remote },
			}),
			{
				is: "repo",
				host: "github.com",
				repository: "acme/shop",
				branch: "main",
				adds: true,
			},
		],
		[
			"git that was never pushed",
			listing({ git: true, place: { state: "here", branch: "dev" } }),
			{ is: "local", branch: "dev", adds: true },
		],
		["a folder without git", listing(), { is: "plain", adds: true }],
		[
			"a folder of repositories",
			listing({ entries: [dir("a", true), dir("b", true), dir("c", false)] }),
			{ is: "several", repositories: 2, adds: true },
		],
		[
			"a folder inside a repository",
			listing({ root: "/work", place: { state: "here", branch: "main" } }),
			{ is: "inside", repository: "work", adds: true },
		],
		[
			"a folder that is missing",
			{ ok: false, path: "/work/shop", error: "missing" } as const,
			{ is: "missing", adds: false },
		],
		[
			"a folder this account may not read",
			{ ok: false, path: "/work/shop", error: "denied" } as const,
			{ is: "denied", adds: false },
		],
		[
			"a folder that did not answer",
			{ ok: false, path: "/work/shop", error: "timeout" } as const,
			{ is: "unreadable", why: "Took too long", adds: false },
		],
		[
			"a folder reached through a link, which Add saves by its name on disk",
			{ ok: false, path: "/work/shop", error: "link" } as const,
			{ is: "linked", why: "Goes through a link", adds: true },
		],
		["a read still on its way", undefined, { is: "looking", adds: false }],
	])("is %s", (_, read, expected) => {
		expect(at(read)).toMatchObject({
			...expected,
			name: "shop",
			source: "/work/shop",
		});
	});

	it("is unreadable when the read itself fails", () => {
		expect(at(undefined, { failed: true })).toMatchObject({
			is: "unreadable",
			why: "Could not be read",
		});
	});

	it.each([
		["not read yet", undefined],
		["missing", { ok: false, path: "/w", error: "missing" } as const],
	])("says nothing while a name is typed and it is %s", (_, read) => {
		expect(at(read, { typing: true })).toBeNull();
	});

	it.each([
		["the same folder", "/work/shop", "/work/shop"],
		["a Windows folder in another case", "c:/Work/Shop", "C:\\work\\shop"],
	])("says %s is already a project, which Add cannot take", (_, url, path) => {
		expect(
			at(listing({ path, git: true }), { projects: [folder(url)] }),
		).toMatchObject({ already: "p1", adds: false });
	});

	it("does not take another folder or a git URL project for this one", () => {
		const found = at(listing(), {
			projects: [
				folder("/work/shop2"),
				folder("/work/shop", { sourceKind: "url" }),
			],
		});
		expect([found?.already, found?.adds]).toEqual([undefined, true]);
	});
});

describe("what stands behind a git URL", () => {
	it.each([
		["https://github.com/acme/shop.git", "github.com", "acme/shop"],
		["git@gitlab.com:team/sub/app.git", "gitlab.com", "team/sub/app"],
		["ssh://git@example.test:22/o/r/", "example.test", "o/r"],
	])("reads %s", (url, host, repository) => {
		expect(foundUrl(url, [])).toMatchObject({
			is: "repo",
			source: url,
			host,
			repository,
			adds: true,
		});
	});

	it.each(["", "C:/work/shop", "https://github.com/onlyowner"])(
		"says nothing for %j",
		(typed) => {
			expect(foundUrl(typed, [])).toBeNull();
		},
	);

	it("says a repository already added by URL is already a project, whatever its case", () => {
		const added = folder("https://github.com/Acme/Shop.git", {
			sourceKind: "url",
			place: {
				state: "here",
				branch: null,
				remote: { ...remote, name: "Acme/Shop" },
			},
		});
		expect(foundUrl("https://github.com/acme/shop", [added])).toMatchObject({
			already: "p1",
			adds: false,
		});
	});
});

describe("the card under the pick", () => {
	const card = async (found: Found | null, error: string | null = null) => {
		const app = await renderWithApp(
			<FoundCard found={found} tone={0} error={error} act={null} />,
		);
		const el = app.container.querySelector(
			'[data-testid="add-project-found"]',
		) as HTMLElement;
		return { is: el.getAttribute("data-found"), text: el.textContent };
	};
	const base = { source: "/work/shop", name: "shop", adds: true };

	it.each([
		[
			"repo",
			{ ...base, is: "repo", repository: "acme/shop", branch: "main" },
			"shopacme/shopmain",
		],
		[
			"local",
			{ ...base, is: "local", branch: "dev" },
			"shopGit, never pusheddev",
		],
		["plain", { ...base, is: "plain" }, "shopNo git/work/shop"],
		[
			"several",
			{ ...base, is: "several", repositories: 1 },
			"shop1 repository/work/shop",
		],
		[
			"several",
			{ ...base, is: "several", repositories: 3 },
			"shop3 repositories/work/shop",
		],
		[
			"inside",
			{ ...base, is: "inside", repository: "work" },
			"shopInside work",
		],
		["missing", { ...base, is: "missing" }, "Not found/work/shop"],
		["denied", { ...base, is: "denied" }, "No access here/work/shop"],
		[
			"unreadable",
			{ ...base, is: "unreadable", why: "Took too long" },
			"FailedNo answerTook too long",
		],
		[
			"linked",
			{ ...base, is: "linked", why: "Goes through a link" },
			"shopGoes through a link",
		],
		["looking", { ...base, is: "looking" }, "Looking/work/shop"],
		["repo", { ...base, is: "repo", already: "p1" }, "shopAlready a project"],
	] as const)("reads %s", async (is, found, words) => {
		const drawn = await card(found);
		expect(drawn.is).toBe(is);
		// The letter of the mark leads the words where the card draws one.
		expect(drawn.text?.replace(/^S(?=shop|Looking)/, "")).toBe(words);
	});

	it("reads refused, with the reason, when Add did not take the pick", async () => {
		expect(
			await card({ ...base, is: "repo" }, "That repository is private."),
		).toEqual({
			is: "refused",
			text: "FailedshopThat repository is private.",
		});
	});

	it("reads nothing, and holds no words, before a pick", async () => {
		expect(await card(null)).toEqual({ is: "nothing", text: "" });
	});
});
