// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabPanel, Tabs, TileTabs } from "./Tabs";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const items = [
	{ value: "all", label: "All", testId: "tab-all" },
	{ value: "threads", label: "Threads", testId: "tab-threads" },
];
const tab = (id: string) =>
	container.querySelector(`[data-testid="${id}"]`) as HTMLElement;

describe("the kit tabs (sheet §0.2)", () => {
	it("gives a one-word tab at least the 24 px target width", async () => {
		await act(async () =>
			root.render(
				<Tabs
					label="Kinds"
					items={items}
					value="all"
					onValueChange={() => {}}
				/>,
			),
		);
		expect(tab("tab-all").className).toContain("min-w-6");
	});

	it("points a filter row's tabs at no panel, since it has none", async () => {
		await act(async () =>
			root.render(
				<Tabs
					label="Kinds"
					items={items}
					value="all"
					onValueChange={() => {}}
				/>,
			),
		);
		expect(tab("tab-all").hasAttribute("aria-controls")).toBe(false);
	});

	it("points each tab at its own panel when panels are given", async () => {
		await act(async () =>
			root.render(
				<Tabs label="Kinds" items={items} value="all" onValueChange={() => {}}>
					<TabPanel value="all">Everything</TabPanel>
					<TabPanel value="threads">Threads only</TabPanel>
				</Tabs>,
			),
		);
		const id = tab("tab-all").getAttribute("aria-controls");
		expect(id).toMatch(/-content-all$/);
		expect(document.getElementById(id ?? "")?.textContent).toBe("Everything");
	});
});

const tiles = [
	{ value: "disk", label: "This computer", icon: null, testId: "tile-disk" },
	{ value: "url", label: "Git URL", icon: null, testId: "tile-url" },
];

describe("the kit tile tabs", () => {
	const draw = async (onPick: (value: string, byKey: boolean) => void) =>
		act(async () =>
			root.render(
				<TileTabs label="From" items={tiles} value="disk" onPick={onPick} />,
			),
		);

	it("is one tab stop whose arrow moves focus and picks, saying a key did it", async () => {
		const onPick = vi.fn();
		await draw(onPick);
		await act(async () => tab("tile-disk").focus());
		await act(async () => {
			tab("tile-disk").dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
			);
			// Radix moves the focus on the next tick.
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(document.activeElement).toBe(tab("tile-url"));
		expect(onPick.mock.calls).toEqual([["url", true]]);
		expect(tiles.map((t) => tab(t.testId).tabIndex)).toEqual([-1, 0]);
	});

	it("picks on a press, saying no key did it", async () => {
		const onPick = vi.fn();
		await draw(onPick);
		const press = new MouseEvent("mousedown", {
			bubbles: true,
			cancelable: true,
			button: 0,
		});
		await act(async () => {
			tab("tile-url").dispatchEvent(press);
		});
		// The press and the focus it gives may each report the same pick.
		expect([...new Set(onPick.mock.calls.map(String))]).toEqual(["url,false"]);
		// The field that opens keeps the focus it takes.
		expect(press.defaultPrevented).toBe(true);
	});
});
