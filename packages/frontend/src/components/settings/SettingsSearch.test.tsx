// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ApiFn, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { SettingsResults } from "./SettingsSearch";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => () => {},
	useSearch: () => undefined,
}));

const GROUPS: Preview = {
	id: "groups",
	label: "Groups",
	sentence: "Sort threads into colonnades.",
	on: false,
	problem: null,
	turnedOff: { says: "Your data stays.", stopsWork: false },
	issue: null,
};
const all = (id: string) =>
	Array.from(document.querySelectorAll(`[data-testid="${id}"]`));
const seen = () => ({
	results: all("settings-result").length,
	loading: all("state-loading").length,
	none: all("settings-no-results").length,
	problem: all("state-problem").map((e) => e.textContent),
});
const search = (query: string, list: ApiFn) =>
	renderWithApp(<SettingsResults query={query} />, {
		api: { "previews.list": list },
	});
const FAILED = "Previews didn't load, so they aren't in these results.Retry";

describe("Settings search, with the previews still to come", () => {
	it("says it is loading before it says nothing matches", async () => {
		let answer = (_: Preview[]) => {};
		await search(
			"colonnades",
			() =>
				new Promise<Preview[]>((done) => {
					answer = done;
				}),
		);
		expect(seen()).toEqual({ results: 0, loading: 1, none: 0, problem: [] });
		await act(async () => answer([GROUPS]));
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 1, loading: 0, none: 0, problem: [] }),
		);
	});

	it("says nothing matches once the list is in", async () => {
		await search("nonexistingwordxyz", () => [GROUPS]);
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 0, loading: 0, none: 1, problem: [] }),
		);
	});

	it("says the previews didn't load, and Retry finds them", async () => {
		let down = true;
		await search("colonnades", () => {
			if (down) throw new Error("down");
			return [GROUPS];
		});
		await waitForUi(() =>
			expect(seen()).toEqual({
				results: 0,
				loading: 0,
				none: 0,
				problem: [FAILED],
			}),
		);
		down = false;
		await act(async () =>
			document
				.querySelector<HTMLButtonElement>(
					'[data-testid="state-problem"] button',
				)
				?.click(),
		);
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 1, loading: 0, none: 0, problem: [] }),
		);
	});

	it("keeps the settings it found when the previews didn't load", async () => {
		await search("keyboard shortcut model list", () => {
			throw new Error("down");
		});
		await waitForUi(() =>
			expect(seen()).toEqual({
				results: 1,
				loading: 0,
				none: 0,
				problem: [FAILED],
			}),
		);
	});
});
