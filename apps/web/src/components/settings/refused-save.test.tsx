// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { setRemaps, shortcutRows } from "@/lib/shortcuts";
import { type RenderedApp, renderWithApp } from "@/test/render";
import { ShortcutsSettings } from "./ShortcutsSettings";
import { SourceDisplayGroup } from "./SourceDisplaySettings";

const REFUSAL = "This device can view and answer, not change this.";
const refuse = () => {
	throw new Error(REFUSAL);
};
const byId = (app: RenderedApp, id: string) =>
	app.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const alerts = (app: RenderedApp) =>
	Array.from(app.container.querySelectorAll('[role="alert"]')).map(
		(el) => el.textContent,
	);
/** One act per wait: the save, its refusal and the render after it are separate tasks. */
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const click = async (app: RenderedApp, id: string) => {
	const el = byId(app, id);
	if (!el) throw new Error(`no ${id}`);
	await act(async () => el.click());
	await settle();
};

const row = () => {
	const found = shortcutRows().find((r) => !r.fixed);
	if (!found) throw new Error("no shortcut can be remapped");
	return found;
};

// Runs while the page is still mounted, so it re-renders the rows.
afterEach(() => act(() => setRemaps({})));

describe("a shortcut with no keys by default", () => {
	it("offers Set keys, then saves and shows the keys a person presses", async () => {
		let saved: unknown;
		const app = await renderWithApp(<ShortcutsSettings />, {
			api: {
				"settings.shortcuts.update": (input) => {
					saved = input.body;
					return input.body;
				},
			},
		});
		const id = "app.closeTab";
		const caps = () =>
			[...(byId(app, `shortcut-${id}`)?.querySelectorAll("kbd") ?? [])].map(
				(k) => k.textContent,
			);
		expect(caps()).toEqual([]);
		expect(byId(app, `shortcut-${id}-remap`)?.textContent).toBe("Set keys");
		await click(app, `shortcut-${id}-remap`);
		await act(async () => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "w",
					code: "KeyW",
					altKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await settle();
		expect(saved).toEqual({ keys: { [id]: "Alt+W" } });
		expect(caps()).toEqual(["Alt", "W"]);
	});
});

describe("a shortcut whose save is refused", () => {
	it("says why on its row after Remap, and keeps its keys", async () => {
		const { id, current } = row();
		const app = await renderWithApp(<ShortcutsSettings />, {
			api: { "settings.shortcuts.update": refuse },
		});
		await click(app, `shortcut-${id}-remap`);
		await act(async () => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "F9",
					code: "F9",
					ctrlKey: true,
					altKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await settle();

		expect(app.calls).toEqual(["settings.shortcuts.update"]);
		expect(alerts(app)).toEqual([REFUSAL]);
		expect(byId(app, `shortcut-${id}`)?.textContent).toContain(REFUSAL);
		expect(row().current).toBe(current);

		await click(app, `shortcut-${id}-remap`);
		expect(alerts(app)).toEqual([]);
	});

	it("says why on its row after Reset, and stays remapped", async () => {
		const { id } = row();
		setRemaps({ [id]: "Mod+Alt+F9" });
		const remapped = row().current;
		const app = await renderWithApp(<ShortcutsSettings />, {
			api: { "settings.shortcuts.update": refuse },
		});
		await click(app, `shortcut-${id}-reset`);

		expect(app.calls).toEqual(["settings.shortcuts.update"]);
		expect(alerts(app)).toEqual([REFUSAL]);
		expect([row().id, row().current, row().changed]).toEqual([
			id,
			remapped,
			true,
		]);
	});
});

describe("the git host's images switch whose save is refused", () => {
	it("says why on its row and stays on", async () => {
		const app = await renderWithApp(<SourceDisplayGroup />, {
			api: {
				"sources.hostImages": { enabled: true },
				"sources.setHostImages": refuse,
			},
		});
		await settle();
		await click(app, "sources-host-images");

		expect(app.calls).toContain("sources.setHostImages");
		expect(alerts(app)).toEqual([REFUSAL]);
		expect(byId(app, "sources-host-images")?.getAttribute("aria-checked")).toBe(
			"true",
		);
	});
});
