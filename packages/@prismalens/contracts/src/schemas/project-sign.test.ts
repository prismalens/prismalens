// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { isOneEmoji, SIGN_TONES, signToneFor } from "./project-sign.js";

describe("isOneEmoji", () => {
	it.each([
		["an emoji", "\u{1F680}"],
		["one with a skin tone", "\u{1F44D}\u{1F3FD}"],
		["a joined family", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"],
		["a flag", "\u{1F1EE}\u{1F1F3}"],
		["a keycap", "1\uFE0F\u20E3"],
	])("takes %s", (_, text) => {
		expect(isOneEmoji(text)).toBe(true);
	});

	it.each([
		["nothing", ""],
		["a letter", "a"],
		["a digit", "1"],
		["two emoji", "\u{1F680}\u{1F680}"],
		["an emoji with a letter", "\u{1F680}a"],
		["a word", "rocket"],
	])("refuses %s", (_, text) => {
		expect(isOneEmoji(text)).toBe(false);
	});
});

describe("signToneFor", () => {
	const names = ["shop", "acme/api", "web", "a", "\u00E9t\u00E9", "tools"];

	it("gives a name the same tone each time, one of the eight", () => {
		expect(names.map((n) => signToneFor(n))).toEqual(
			names.map((n) => signToneFor(n)),
		);
		expect(names.map((n) => SIGN_TONES[signToneFor(n)] !== undefined)).toEqual(
			names.map(() => true),
		);
		// Stored tones must not move between versions.
		expect([signToneFor("shop"), signToneFor("acme/api")]).toEqual(
			[1, 0],
		);
		expect(new Set(names.map((n) => signToneFor(n))).size).toBeGreaterThan(1);
	});

	it("takes another tone when the name's own is taken, not a neighbour of it", () => {
		const own = signToneFor("shop");
		expect(signToneFor("shop", [own])).toBe((own + 3) % 8);
	});

	it("gives every tone out once before any repeats", () => {
		const used: number[] = [];
		for (let i = 0; i < SIGN_TONES.length; i++)
			used.push(signToneFor("shop", used));
		expect([...used].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
		expect(signToneFor("shop", used)).toBe(signToneFor("shop"));
	});

	it("takes the one tone still free", () => {
		const own = signToneFor("shop");
		const free = (own + 5) % 8;
		const used = [0, 1, 2, 3, 4, 5, 6, 7].filter((t) => t !== free);
		expect(signToneFor("shop", used)).toBe(free);
	});
});
