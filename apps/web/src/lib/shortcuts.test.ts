// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from "vitest";
import {
	bindingOf,
	goTarget,
	comboFromEvent,
	matches,
	parseKeys,
	setRemaps,
	takenBy,
} from "./shortcuts";

describe("shortcuts", () => {
	beforeEach(() => {
		setRemaps({});
		Object.defineProperty(navigator, "platform", {
			value: "Linux x86_64",
			configurable: true,
		});
	});

	it("parseKeys parses a valid combo and rejects a chord and junk", () => {
		// Valid single combo
		const single = parseKeys("Mod+K");
		expect(single).toEqual([[["Control"], [], "k"]]);

		// No chords since letters always type (#1101): a two-key binding is junk too.
		expect(parseKeys("G T")).toBe(null);
		expect(parseKeys("")).toBe(null);
		expect(parseKeys("A B C")).toBe(null);
		expect(parseKeys("Unknown+K")).toBe(null);
		expect(parseKeys("Ctrl+")).toBe(null);
	});

	it("matches for Mod+K matches Ctrl+k on a non-Mac platform", () => {
		Object.defineProperty(navigator, "platform", {
			value: "Linux x86_64",
			configurable: true,
		});

		const ctrlK = new KeyboardEvent("keydown", {
			key: "k",
			ctrlKey: true,
			metaKey: false,
		});
		expect(matches(ctrlK, "app.search")).toBe(true);

		const metaK = new KeyboardEvent("keydown", {
			key: "k",
			ctrlKey: false,
			metaKey: true,
		});
		expect(matches(metaK, "app.search")).toBe(false);
	});

	it("matches Ctrl+` by e.code Backquote", () => {
		const backquote = new KeyboardEvent("keydown", {
			key: "Dead",
			code: "Backquote",
			ctrlKey: true,
		});
		expect(matches(backquote, "app.terminal")).toBe(true);
	});

	it("matches ? with Shift held", () => {
		const question = new KeyboardEvent("keydown", {
			key: "?",
			shiftKey: true,
		});
		expect(matches(question, "app.help")).toBe(true);
	});

	it("requires the exact modifiers for the sidebar key", () => {
		const ctrlBracket = new KeyboardEvent("keydown", {
			key: "[",
			ctrlKey: true,
		});
		expect(matches(ctrlBracket, "app.foldSidebar")).toBe(false);

		const plainBracket = new KeyboardEvent("keydown", {
			key: "[",
		});
		expect(matches(plainBracket, "app.foldSidebar")).toBe(true);
	});

	it("setRemaps ignores fixed id and unknown id, and bindingOf returns the remap", () => {
		expect(bindingOf("app.search")).toBe("Mod+K");
		expect(bindingOf("list-open")).toBe("Enter");

		setRemaps({
			"app.search": "Mod+P",
			"list-open": "Space", // fixed: true
			"unknown-id": "Mod+U", // unknown
		});

		expect(bindingOf("app.search")).toBe("Mod+P");
		expect(bindingOf("list-open")).toBe("Enter");
		expect(bindingOf("unknown-id")).toBe("");
	});

	// Letters always type (#1101): Alt+H goes to Home, a bare h goes nowhere.
	it("goTarget finds Home for Alt+H and nothing for a bare h", () => {
		const altH = new KeyboardEvent("keydown", { key: "h", altKey: true });
		expect(goTarget(altH)).toBe("home");

		const plainH = new KeyboardEvent("keydown", { key: "h" });
		expect(goTarget(plainH)).toBe(null);
	});

	it("comboFromEvent returns null for lone Shift, and Mod+Shift+O on non-Mac for Ctrl+Shift+o", () => {
		Object.defineProperty(navigator, "platform", {
			value: "Linux x86_64",
			configurable: true,
		});

		const loneShift = new KeyboardEvent("keydown", {
			key: "Shift",
			shiftKey: true,
		});
		expect(comboFromEvent(loneShift)).toBe(null);

		const ctrlShiftO = new KeyboardEvent("keydown", {
			key: "o",
			ctrlKey: true,
			shiftKey: true,
		});
		expect(comboFromEvent(ctrlShiftO)).toBe("Mod+Shift+O");
	});

	it("takenBy finds a clash", () => {
		const clash = takenBy("Mod+K", "app.foldSidebar");
		expect(clash?.id).toBe("app.search");

		const noClash = takenBy("Mod+K", "app.search");
		expect(noClash).toBe(null);
	});
});
