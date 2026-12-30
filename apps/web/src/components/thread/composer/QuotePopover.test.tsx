// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it, vi } from "vitest";
import { setRemaps } from "@/lib/shortcuts";
import { renderWithApp } from "@/test/render";
import { QuotePopover } from "./QuotePopover";

afterEach(() => {
	window.getSelection()?.removeAllRanges();
	document.querySelector('[data-testid="transcript"]')?.remove();
});

describe("QuotePopover (#1193 bar 6.7)", () => {
	it("shows its bar for a selection made before it mounted, as the lazy part loads after the reader selects", async () => {
		const transcript = document.createElement("div");
		transcript.dataset.testid = "transcript";
		transcript.innerHTML = '<p data-at="main:4">Retry the call three times</p>';
		document.body.appendChild(transcript);
		const range = document.createRange();
		range.selectNodeContents(transcript.querySelector("p") as HTMLElement);
		window.getSelection()?.addRange(range);

		await renderWithApp(<QuotePopover threadId="t1" onQuote={() => {}} />);

		await vi.waitFor(() =>
			expect(
				document
					.querySelector('[data-testid="quote-popover"]')
					?.getAttribute("aria-label"),
			).toBe("Selection"),
		);
	});

	it("quotes on the registry's current binding, and not on AltGr+L or the old keys", async () => {
		const transcript = document.createElement("div");
		transcript.dataset.testid = "transcript";
		transcript.innerHTML = '<p data-at="main:4">Retry the call three times</p>';
		document.body.appendChild(transcript);
		const onQuote = vi.fn();
		await renderWithApp(<QuotePopover threadId="t1" onQuote={onQuote} />);
		const press = (key: string, mods: KeyboardEventInit, altGr = false) => {
			const range = document.createRange();
			range.selectNodeContents(transcript.querySelector("p") as HTMLElement);
			window.getSelection()?.removeAllRanges();
			window.getSelection()?.addRange(range);
			const e = new KeyboardEvent("keydown", {
				key,
				code: `Key${key === "ł" ? "L" : key.toUpperCase()}`,
				bubbles: true,
				cancelable: true,
				...mods,
			});
			if (altGr)
				Object.defineProperty(e, "getModifierState", {
					value: (name: string) => name === "AltGraph",
				});
			document.body.dispatchEvent(e);
			return e.defaultPrevented;
		};
		expect(press("l", { ctrlKey: true })).toBe(true);
		setRemaps({ "selection.quote": "Mod+J" });
		expect(press("l", { ctrlKey: true })).toBe(false);
		expect(press("j", { ctrlKey: true })).toBe(true);
		setRemaps({ "selection.quote": "Mod+Alt+L" });
		// Windows reports AltGr as Ctrl+Alt: only its own state tells the two apart.
		expect(press("ł", { ctrlKey: true, altKey: true }, true)).toBe(false);
		expect(press("l", { ctrlKey: true, altKey: true })).toBe(true);
		setRemaps({});
		expect(onQuote.mock.calls.length).toBe(3);
	});
});
