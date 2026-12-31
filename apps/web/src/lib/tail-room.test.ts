// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { sentRowIndex, tailRoom } from "@/lib/tail-room";

it("leaves room only while the sent message and its reply are shorter than the view", () => {
	expect(tailRoom(600, 100)).toBe(500);
	expect(tailRoom(600, 900)).toBe(0);
});

it("finds the message just sent, before and after the record takes it", () => {
	const before = [
		{ at: "main:1", sent: true },
		{ at: "main:2" },
	];
	const pending = [...before, { at: null, sent: true }];
	const recorded = [
		...before,
		{ at: "main:3", sent: true },
		{ at: null, sent: true },
	];
	expect(sentRowIndex(pending, "main:2")).toBe(2);
	expect(sentRowIndex(recorded, "main:2")).toBe(2);
	expect(sentRowIndex(before, "main:2")).toBe(-1);
	expect(sentRowIndex(pending, null)).toBe(0);
});
