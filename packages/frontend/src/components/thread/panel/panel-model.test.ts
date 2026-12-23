// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { panelSearchOf } from "./panel-model";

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
	it("reads a pull-request link by key as the same state as the old section link", () => {
		const state = { panel: "thread", section: "pull-requests:p1" };
		expect(panelSearchOf({ panel: "pull-request", key: "p1" })).toEqual(state);
		expect(panelSearchOf(state)).toEqual(state);
	});

	it("reads a file link by key and line as the files pane at that line", () => {
		expect(
			panelSearchOf({ panel: "file", key: "repo:a.ts", line: "3" }),
		).toEqual({ panel: "files", path: "repo:a.ts", line: 3 });
	});

	it("reads a sub-agent link by key as the thread pane's sub-agent section", () => {
		expect(panelSearchOf({ panel: "sub-agent", key: "s1" })).toEqual({
			panel: "thread",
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
		{ panel: "thread" },
		{ panel: "kind" },
		{ panel: "new" },
		{ panel: "thread", section: "pull-requests" },
		{ panel: "thread", section: "threads" },
		{ panel: "files", path: "repo:a.ts", line: 3, view: "file" },
		{ panel: "changes", scope: "turn", turn: 0, view: "diff", split: "thread" },
		{ panel: "changes", path: "repo:a.ts", scope: "uncommitted" },
	])("reads the old pane link %o exactly as before", (link) => {
		expect(panelSearchOf(link)).toEqual(link);
	});
});
