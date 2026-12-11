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
	owner: BrowserTab["owner"] = "human",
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
					tab={{ ...tab, owner }}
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
				key: "Escape",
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
it("sends a plain Escape to the page and keeps focus on the frame", async () => {
	await withFrame("Win32", async (frame, input) => {
		await act(async () =>
			frame.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}),
			),
		);
		expect(input.mock.calls).toEqual([[{ kind: "key", key: "Escape" }]]);
		expect(document.activeElement).toBe(frame);
	});
});

it.each([
	["human", "browser-hand-back"],
	["agent", "browser-take-control"],
] as const)(
	"two quick Escapes send one key and focus the %s control",
	async (owner, controlId) => {
		const now = vi.spyOn(Date, "now").mockReturnValue(1000);
		try {
			await withFrame(
				"Win32",
				async (frame, input) => {
					const control = document.querySelector<HTMLElement>(
						`[data-testid="${controlId}"]`,
					);
					if (!control) throw new Error(`missing ${controlId}`);
					await act(async () =>
						frame.dispatchEvent(
							new KeyboardEvent("keydown", {
								key: "Escape",
								bubbles: true,
								cancelable: true,
							}),
						),
					);
					now.mockReturnValue(1400);
					await act(async () =>
						frame.dispatchEvent(
							new KeyboardEvent("keydown", {
								key: "Escape",
								bubbles: true,
								cancelable: true,
							}),
						),
					);
					expect(input.mock.calls).toEqual([[{ kind: "key", key: "Escape" }]]);
					expect(document.activeElement).toBe(control);
				},
				owner,
			);
		} finally {
			now.mockRestore();
		}
	},
);

it("sends both Escapes 600 ms apart and keeps focus on the frame", async () => {
	const now = vi.spyOn(Date, "now").mockReturnValue(1000);
	try {
		await withFrame("Win32", async (frame, input) => {
			await act(async () =>
				frame.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				),
			);
			now.mockReturnValue(1600);
			await act(async () =>
				frame.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				),
			);
			expect(input.mock.calls).toEqual([
				[{ kind: "key", key: "Escape" }],
				[{ kind: "key", key: "Escape" }],
			]);
			expect(document.activeElement).toBe(frame);
		});
	} finally {
		now.mockRestore();
	}
});

it.each([
	["Win32", undefined],
	["Win32", "Q"],
	["Win32", "Mod+P"],
	["MacIntel", undefined],
	["MacIntel", "Q"],
	["MacIntel", "Mod+P"],
])(
	"describes the double Escape exit on %s with remap %s",
	async (platform, remap) => {
		const shortcut = shortcutForAction("app.search");
		if (!shortcut) throw new Error("app.search shortcut missing");
		setRemaps(remap ? { [shortcut.id]: remap } : {});
		await withFrame(platform, async (frame) => {
			expect(frame.getAttribute("aria-description")).toBe(
				"Your keys go to the page. Press Escape twice to leave.",
			);
		});
	},
);

it("sends q to the page when commands are remapped to Q", async () => {
	const shortcut = shortcutForAction("app.search");
	if (!shortcut) throw new Error("app.search shortcut missing");
	setRemaps({ [shortcut.id]: "Q" });
	await withFrame("Win32", async (frame, input) => {
		await act(async () =>
			frame.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "q",
					bubbles: true,
					cancelable: true,
				}),
			),
		);
		expect(input.mock.calls).toEqual([[{ kind: "text", text: "q" }]]);
	});
});
