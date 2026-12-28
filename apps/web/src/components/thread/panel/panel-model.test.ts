// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { panelSearchOf, paneWide } from "./panel-model";

describe("a command read whole", () => {
	it("needs the ask that wants to run it, and never sits under another pane", () => {
		expect(panelSearchOf({ panel: "command", command: "a1" })).toEqual({
			panel: "command",
			command: "a1",
		});
		expect(panelSearchOf({ panel: "command" })).toEqual({});
		expect(panelSearchOf({ panel: "changes", split: "command" })).toEqual({
			panel: "changes",
		});
	});
});

describe("panelSearchOf (#1024)", () => {
	it("keeps valid panel, section, path, and line", () => {
		expect(
			panelSearchOf({
				panel: "changes",
				section: "plan",
				path: "src/a.ts",
				line: 12,
			}),
		).toEqual({
			panel: "changes",
			section: "plan",
			path: "src/a.ts",
			line: 12,
		});
	});

	it("keeps a page named by branch and seq, and drops one without a seq or too long", () => {
		expect(panelSearchOf({ panel: "page", page: "run:12" })).toEqual({
			panel: "page",
			page: "run:12",
		});
		expect(panelSearchOf({ panel: "page", page: "a1" })).toEqual({});
		expect(panelSearchOf({ page: "run:" })).toEqual({});
		expect(panelSearchOf({ page: `${"b".repeat(300)}:1` })).toEqual({});
	});

	it("reads a page tab's own link by key", () => {
		expect(panelSearchOf({ panel: "page", key: "run:12" })).toEqual({
			panel: "page",
			page: "run:12",
		});
	});

	it("drops panel bogus, line 0, and line x", () => {
		expect(
			panelSearchOf({
				panel: "bogus",
				line: "0",
			}),
		).toEqual({});

		expect(
			panelSearchOf({
				line: "x",
			}),
		).toEqual({});
	});
});

describe("panelSearchOf links by tab type", () => {
	it("reads a pull-request link by key as its place in the Pull requests tab", () => {
		const state = { panel: "pull-requests", section: "pull-requests:p1" };
		expect(panelSearchOf({ panel: "pull-request", key: "p1" })).toEqual(state);
		expect(panelSearchOf(state)).toEqual(state);
	});

	it("reads a file link by key and line as the files pane at that line", () => {
		expect(
			panelSearchOf({ panel: "file", key: "repo:a.ts", line: "3" }),
		).toEqual({ panel: "files", path: "repo:a.ts", line: 3 });
	});

	it("reads a sub-agent link by key as its place in the Sub-agents tab", () => {
		expect(panelSearchOf({ panel: "sub-agent", key: "s1" })).toEqual({
			panel: "sub-agents",
			section: "sub-agent:s1",
		});
	});

	it("opens nothing for a terminal link", () => {
		expect(panelSearchOf({ panel: "terminal" })).toEqual({});
	});

	it("opens nothing for a keyed type without a key, or an unknown panel", () => {
		expect(panelSearchOf({ panel: "pull-request" })).toEqual({});
		expect(panelSearchOf({ panel: "nope", key: "p1" })).toEqual({});
	});

	it.each([
		{ panel: "changes" },
		{ panel: "files" },
		{ panel: "browser" },
		{ panel: "pull-requests" },
		{ panel: "sub-agents" },
		{ panel: "kind" },
		{ panel: "new" },
		{ panel: "files", path: "repo:a.ts", line: 3, view: "file" },
		{ panel: "changes", scope: "turn", turn: 0, view: "diff", split: "kind" },
		{ panel: "changes", path: "repo:a.ts", scope: "uncommitted" },
	])("reads the pane link %o as it is", (link) => {
		expect(panelSearchOf(link)).toEqual(link);
	});
});

describe("addresses that name the old Details tab", () => {
	it.each([
		[{ panel: "thread" }, { box: "workspace" }],
		[{ panel: "details" }, { box: "workspace" }],
		[{ panel: "thread", section: "plan" }, { box: "workspace" }],
		[{ panel: "thread", section: "steps" }, { box: "workspace" }],
		[{ panel: "thread", section: "machine" }, { box: "machine" }],
		[{ panel: "thread", split: "changes" }, { panel: "changes" }],
		[{ panel: "changes", split: "thread" }, { panel: "changes" }],
		[
			{ panel: "thread", section: "pull-requests" },
			{ panel: "pull-requests" },
		],
		[
			{ panel: "thread", section: "pull-requests:p1", split: "files" },
			{
				panel: "pull-requests",
				section: "pull-requests:p1",
				split: "files",
			},
		],
		[{ panel: "thread", section: "threads" }, { panel: "sub-agents" }],
		[
			{ panel: "thread", section: "sub-agent:s1" },
			{ panel: "sub-agents", section: "sub-agent:s1" },
		],
	])("%o opens as %o, with nothing left of the old name", (link, state) => {
		// The router lays the result over the raw address.
		const seen = { ...link, ...panelSearchOf(link) };
		expect(seen).toEqual(state);
	});
});

it("the diff and a page widen the panel", () => {
	const PANES = ["kind", "pull-requests", "sub-agents", "changes", "files", "page"] as const;
	expect(PANES.filter(paneWide)).toEqual(["changes", "page"]);
});
