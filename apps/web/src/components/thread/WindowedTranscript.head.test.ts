// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { headMoved } from "./WindowedTranscript";

describe("headMoved: rows joining or leaving above the first shared row", () => {
	it.each([
		["rows added at the head", ["c", "d"], ["a", "b", "c", "d"], true],
		["rows removed from the head", ["a", "b", "c", "d"], ["c", "d"], true],
		["a row inserted in the middle", ["a", "b", "d"], ["a", "b", "c", "d"], false],
		["a row removed from the middle", ["a", "b", "c"], ["a", "c"], false],
		["rows added at the end", ["a", "b"], ["a", "b", "c"], false],
		["a row removed from the end", ["a", "b", "c"], ["a", "b"], false],
		["two lists of the same length", ["a", "b"], ["x", "a"], false],
		["the earlier edge leaving as head rows arrive", ["edge-before", "c", "d"], ["a", "b", "c", "d"], true],
		["the earlier edge arriving with head rows", ["c", "d"], ["edge-before", "a", "c", "d"], true],
		["two lists with nothing in common", ["a", "b"], ["x", "y", "z"], false],
		["the first old row renamed while later ones shift", ["old", "b", "c"], ["n", "new", "b", "c"], true],
	])("%s", (_case, before, after, moved) => {
		expect(headMoved(before, after)).toBe(moved);
	});
});
