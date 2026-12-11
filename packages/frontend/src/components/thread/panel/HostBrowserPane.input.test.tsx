// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowserTab } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setRemaps, shortcutForAction } from "@/lib/shortcuts";

afterEach(() => setRemaps({}));

import { LiveView } from "./HostBrowserPane";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const tab: BrowserTab = {
	id: "t1",
	threadId: "th-1",
	url: "https://example.com",
	title: "Example",
	loading: false,
	owner: "human",
	generation: 1,
	lastAction: null,
	busy: false,
};

async function withFrame(
	platform: string,
	run: (frame: HTMLElement, input: ReturnType<typeof vi.fn>) => Promise<void>,
) {
	const original = Object.getOwnPropertyDescriptor(navigator, "platform");
	Object.defineProperty(navigator, "platform", {
		configurable: true,
		value: platform,
	});
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	const input = vi.fn();
	try {
		await act(async () =>
			root.render(
				<LiveView
					tab={tab}
					frame={{
						src: "data:image/jpeg;base64,AA==",
						width: 1000,
						height: 500,
					}}
					flash={null}
					onControl={vi.fn()}
					onInput={input}
				/>,
			),
		);
		const frame = container.querySelector<HTMLElement>(
			'[data-testid="browser-frame"]',
		);
		if (!frame) throw new Error("browser frame missing");
		frame.focus();
		await run(frame, input);
	} finally {
		await act(async () => root.unmount());
		container.remove();
		if (original) Object.defineProperty(navigator, "platform", original);
		else Reflect.deleteProperty(navigator, "platform");
	}
}

it("sends a Windows AltGraph character as text", async () => {
	await withFrame("Win32", async (frame, input) => {
		const event = new KeyboardEvent("keydown", {
			key: "@",
			ctrlKey: true,
			altKey: true,
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(event, "getModifierState", {
			value: (key: string) => key === "AltGraph",
		});
		await act(async () => frame.dispatchEvent(event));
		expect(input.mock.calls).toEqual([[{ kind: "text", text: "@" }]]);
	});
});

it("sends a Mac Option character as text", async () => {
	await withFrame("MacIntel", async (frame, input) => {
		await act(async () =>
			frame.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "\u00f8",
					altKey: true,
					bubbles: true,
					cancelable: true,
				}),
			),
		);
		expect(input.mock.calls).toEqual([[{ kind: "text", text: "\u00f8" }]]);
	});
});

it.each([
	["Win32", "ctrlKey", "Ctrl"],
	["MacIntel", "metaKey", "Cmd"],
] as const)(
	"keeps %s reserved keys uncancelled and cancels the page shortcut",
	async (platform, modifier, _label) => {
		await withFrame(platform, async (frame, input) => {
			const tabKey = new KeyboardEvent("keydown", {
				key: "Tab",
				[modifier]: true,
				bubbles: true,
				cancelable: true,
			});
			const escapeKey = new KeyboardEvent("keydown", {
				key: "escapeKey",
				[modifier]: true,
				bubbles: true,
				cancelable: true,
			});
			const selectAll = new KeyboardEvent("keydown", {
				key: "a",
				[modifier]: true,
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				frame.dispatchEvent(tabKey);
				frame.dispatchEvent(escapeKey);
				frame.dispatchEvent(selectAll);
			});
			expect(tabKey.defaultPrevented).toBe(false);
			expect(escapeKey.defaultPrevented).toBe(false);
			expect(selectAll.defaultPrevented).toBe(true);
			expect(input.mock.calls).toEqual([
				[{ kind: "key", key: "ControlOrMeta+a" }],
			]);
		});
	},
);
it("omits the exit description when commands are remapped to a plain key", async () => {
	const shortcut = shortcutForAction("app.search");
	if (!shortcut) throw new Error("app.search shortcut missing");
	setRemaps({ [shortcut.id]: "p" });
	await withFrame("Win32", async (frame) => {
		expect(frame.getAttribute("aria-description")).toBe(null);
	});
});
it("describes the modified command shortcut after remapping on Windows", async () => {
	const shortcut = shortcutForAction("app.search");
	if (!shortcut) throw new Error("app.search shortcut missing");
	setRemaps({ [shortcut.id]: "Mod+P" });
	await withFrame("Win32", async (frame) => {
		expect(frame.getAttribute("aria-description")).toBe(
			"Your keys go to the page. Ctrl+P opens commands.",
		);
	});
});

it("describes Ctrl+K as the way to open commands on Windows", async () => {
	await withFrame("Win32", async (frame) => {
		expect(frame.getAttribute("aria-description")).toBe(
			"Your keys go to the page. Ctrl+K opens commands.",
		);
	});
});

it("describes Cmd+K as the way to open commands on Mac", async () => {
	await withFrame("MacIntel", async (frame) => {
		expect(frame.getAttribute("aria-description")).toBe(
			"Your keys go to the page. Cmd+K opens commands.",
		);
	});
});
