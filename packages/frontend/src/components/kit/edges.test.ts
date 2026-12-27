// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { KeyboardEvent } from "react";
import { describe, expect, it } from "vitest";
import { caretAt, intoResults } from "./edges";

/** A key event from a field holding "abcdef" with `from`..`to` selected. */
function keyFrom(from: number, to: number) {
	const input = document.createElement("input");
	input.value = "abcdef";
	input.setSelectionRange(from, to);
	return { target: input } as unknown as KeyboardEvent;
}

describe("caretAt", () => {
	it.each([
		["a selection from 0 to 3", 0, 3, { start: false, end: false }],
		["the whole value selected", 0, 6, { start: false, end: false }],
		["a selection from 3 to the end", 3, 6, { start: false, end: false }],
		["a collapsed caret at 0", 0, 0, { start: true, end: false }],
		["a collapsed caret at the end", 6, 6, { start: false, end: true }],
	])(
		"reads %s: only a collapsed caret is at an edge",
		(_name, from, to, at) => {
			expect(caretAt(keyFrom(from, to))).toEqual(at);
		},
	);
});

describe("intoResults", () => {
	const press = (key: string, more: object = {}) =>
		({ key, nativeEvent: {}, ...more }) as unknown as KeyboardEvent;

	it.each([
		["Down", press("ArrowDown"), true],
		["Enter", press("Enter"), true],
		["Up", press("ArrowUp"), false],
		["Down with Alt", press("ArrowDown", { altKey: true }), false],
		["Enter while composing", press("Enter", { nativeEvent: { isComposing: true } }), false],
	])("%s from a search field", (_name, e, goes) => {
		expect(intoResults(e)).toBe(goes);
	});
});
