// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/wire";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { LIVE_REFRESH_MS, setConnected } from "@/lib/api/live-refresh";
import { type ApiMap, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { PreviewsSettings } from "./PreviewsSettings";
import { searchSettings } from "./settings-search";
import { hiddenPages } from "./use-hidden-pages";

const preview = (id: string, over: Partial<Preview> = {}): Preview => ({
	id,
	label: id === "groups" ? "Groups" : "Commands",
	sentence: `What ${id} gives you.`,
	on: false,
	problem: null,
	turnedOff: { says: "Your data stays.", stopsWork: false },
	issue: null,
	...over,
});
const by = (id: string) =>
	document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const isOn = (id: string) =>
	by(`preview-switch-${id}`)?.getAttribute("aria-checked");
const press = (id: string) => act(async () => by(id)?.click());

const OWNER = { via: "device", scopes: ["admin:access"], reason: null };
async function show(list: Preview[], api: ApiMap = {}) {
	const app = await renderWithApp(<PreviewsSettings />, {
		api: { "operator.whoami": OWNER, "previews.list": () => list, ...api },
	});
	await waitForUi(() => expect(by("previews-settings")).not.toBeNull());
	return app;
}

describe("Settings, Previews", () => {
	it("says what each one gives, what turning it off does and where to report, and shows it off", async () => {
		await show([preview("groups", { issue: "https://example.test/12" })]);
		expect(by("previews-settings")?.textContent).toContain(
			"Try features before they're finished. You can turn each one off again.",
		);
		const row = by("preview-row-groups");
		expect(row?.textContent).toBe(
			"GroupsWhat groups gives you.When you turn it off: Your data stays.Tell us what's wrong",
		);
		expect(row?.querySelector("a")?.href).toBe("https://example.test/12");
		expect(isOn("groups")).toBe("false");
	});

	it("turns one on at once and shows the server's answer", async () => {
		const sent: unknown[] = [];
		let held = preview("groups");
		await show([], {
			"previews.list": () => [held],
			"previews.set": ({ params, body }) => {
				sent.push([params, body]);
				held = preview("groups", { on: true });
				return [held];
			},
		});
		await press("preview-switch-groups");
		await waitForUi(() => expect(isOn("groups")).toBe("true"));
		expect(sent).toEqual([[{ id: "groups" }, { on: true }]]);
	});

	it("shows a newer change over its own late answer", async () => {
		let held = preview("groups");
		await show([], {
			"previews.list": () => [held],
			"previews.set": () => {
				held = preview("groups", { problem: "not_stopped" });
				return [preview("groups", { on: true })];
			},
		});
		await press("preview-switch-groups");
		await waitForUi(() => expect(by("preview-problem-groups")).not.toBeNull());
		expect(isOn("groups")).toBe("false");
	});

	it("reads the list again while the change stream is down, and not while it is up", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			let held = preview("groups");
			const { queryClient } = await show([], { "previews.list": () => [held] });
			held = preview("groups", { on: true });
			await act(async () => vi.advanceTimersByTime(LIVE_REFRESH_MS));
			await waitForUi(() => expect(isOn("groups")).toBe("true"));
			act(() => setConnected(queryClient, true));
			held = preview("groups");
			await act(async () => vi.advanceTimersByTime(LIVE_REFRESH_MS * 3));
			expect(isOn("groups")).toBe("true");
		} finally {
			vi.useRealTimers();
		}
	});

	it("shows what the server holds after it refuses a change", async () => {
		let held = preview("groups");
		await show([], {
			"previews.list": () => [held],
			"previews.set": () => {
				held = preview("groups", { problem: "not_stopped" });
				throw new Error("Groups couldn't start, so it is off.");
			},
		});
		await press("preview-switch-groups");
		await waitForUi(() => expect(by("preview-problem-groups")).not.toBeNull());
		expect(isOn("groups")).toBe("false");
	});

	it("asks before turning off one that stops work, with a plain button, and Cancel leaves it on", async () => {
		const sent: unknown[] = [];
		let on = preview("commands", {
			on: true,
			turnedOff: {
				says: "Commands still running are stopped.",
				stopsWork: true,
			},
		});
		await show([], {
			"previews.list": () => [on],
			"previews.set": ({ params, body }) => {
				sent.push([params, body]);
				on = { ...on, on: false };
				return [on];
			},
		});
		await press("preview-switch-commands");
		expect(by("preview-off-confirm")?.dataset.tone).toBe("plain");
		expect(by("preview-off-confirm")?.textContent).toContain(
			"Commands still running are stopped.",
		);
		await press("preview-off-confirm-cancel");
		expect([sent, isOn("commands")]).toEqual([[], "true"]);

		await press("preview-switch-commands");
		await press("preview-off-confirm-ok");
		await waitForUi(() => expect(isOn("commands")).toBe("false"));
		expect(sent).toEqual([[{ id: "commands" }, { on: false }]]);
	});

	it.each([
		["unreadable", "This switch couldn't be read, so the feature is off."],
		["not_started", "This didn't start. Turn it off and on again."],
		[
			"not_stopped",
			"Part of this is still running. Restart PrismaLens to stop it.",
		],
	] as const)("says so when one is %s", async (problem, words) => {
		await show([preview("groups", { problem })]);
		expect(by("preview-problem-groups")?.textContent).toBe(words);
	});

	it("is read-only on a device that is not the owner's, and says why", async () => {
		await show([preview("groups")], {
			"operator.whoami": { ...OWNER, scopes: ["threads:read"] },
		});
		await waitForUi(() =>
			expect(by("host-only")?.textContent).toBe(
				"Only the owner can turn a preview on or off.",
			),
		);
		expect(by("preview-switch-groups")?.disabled).toBe(true);
	});
});

describe("where Previews shows", () => {
	it("hides the page while there are none, or before the server has said", () => {
		// Connected apps is a preview's page, hidden until that preview is on.
		expect([...hiddenPages(undefined)]).toEqual(["apps", "previews"]);
		expect([...hiddenPages([])]).toEqual(["apps", "previews"]);
		expect([...hiddenPages([preview("groups")])]).toEqual(["apps"]);
	});

	it("finds each listed preview by its name, and nothing when none are listed", () => {
		expect(
			searchSettings("gives commands", [
				preview("groups"),
				preview("commands"),
			]),
		).toEqual([
			{
				tab: "previews",
				anchor: "preview-row-commands",
				name: "Commands",
				sentence: "What commands gives you.",
				also: "preview unfinished try",
			},
		]);
		expect(searchSettings("unfinished")).toEqual([]);
	});

	it("leaves out a setting whose preview is off or unknown", () => {
		const row = {
			tab: "general" as const,
			name: "Group colour",
			sentence: "One colour each.",
			preview: "groups" as never,
		};
		const names = (list: Preview[]) =>
			searchSettings("colour", list, [row]).map((r) => r.name);
		expect(names([preview("groups", { on: true })])).toEqual(["Group colour"]);
		expect(names([preview("groups")])).toEqual([]);
		expect(names([])).toEqual([]);
	});
});
