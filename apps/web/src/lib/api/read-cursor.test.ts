// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { LIVE_CURSOR_HEADER as CONTRACT_CURSOR_HEADER } from "@prismalens/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReadCursor, LIVE_CURSOR_HEADER } from "./read-cursor";

describe("read-cursor (#1181)", () => {
	let reads = createReadCursor();
	beforeEach(() => {
		reads = createReadCursor();
	});

	it("keeps the smallest seq within one epoch, ignores null and malformed values, and keeps the first epoch when a later one differs", () => {
		// Tracks earliest read cursor across API responses and ignores invalid values.
		reads.noteReadCursor(null);
		expect(reads.readCursor()).toBeUndefined();
		reads.noteReadCursor("");
		expect(reads.readCursor()).toBeUndefined();
		reads.noteReadCursor("invalid");
		expect(reads.readCursor()).toBeUndefined();
		reads.noteReadCursor("epoch.abc");
		expect(reads.readCursor()).toBeUndefined();

		reads.noteReadCursor("ep1.10");
		expect(reads.readCursor()).toBe("ep1.10");

		reads.noteReadCursor("ep1.15");
		expect(reads.readCursor()).toBe("ep1.10");
		reads.noteReadCursor("ep1.5");
		expect(reads.readCursor()).toBe("ep1.5");
		reads.noteReadCursor("ep1.8");
		expect(reads.readCursor()).toBe("ep1.5");

		reads.noteReadCursor("ep2.1");
		expect(reads.readCursor()).toBe("ep1.5");
	});

	it("reports missedSince based on epoch match, beat boundary, and frame boundary", () => {
		// Frames missed since first read trigger catchup or replay.
		expect(reads.missedSince("ep1.10", false)).toBe(false);
		expect(reads.missedSince("ep1.10", true)).toBe(false);

		reads.noteReadCursor("ep1.5");

		expect(reads.missedSince("ep2.1", false)).toBe(true);
		expect(reads.missedSince("ep2.1", true)).toBe(true);

		expect(reads.missedSince("ep1.4", true)).toBe(false);
		expect(reads.missedSince("ep1.5", true)).toBe(false);
		expect(reads.missedSince("ep1.6", true)).toBe(true);

		expect(reads.missedSince("ep1.5", false)).toBe(false);
		expect(reads.missedSince("ep1.6", false)).toBe(false);
		expect(reads.missedSince("ep1.7", false)).toBe(true);
	});

	it("matches the contracts LIVE_CURSOR_HEADER constant", () => {
		// Header name matches across contracts and frontend without loading contracts schema.
		expect(LIVE_CURSOR_HEADER).toBe(CONTRACT_CURSOR_HEADER);
	});

	it("re-reads every response from before the page joined the stream, and none after", () => {
		const late = vi.fn();
		reads.noteJoined("ep1.10", false, late);
		reads.noteReadCursor("ep1.9");
		expect(late).not.toHaveBeenCalled();
		reads.noteReadCursor("ep1.7");
		reads.noteReadCursor("ep1.5");
		expect(late).toHaveBeenCalledTimes(2);
	});

	it("a read at a joined beat's cursor missed nothing", () => {
		const late = vi.fn();
		reads.noteJoined("ep1.10", true, late);
		reads.noteReadCursor("ep1.10");
		expect(late).not.toHaveBeenCalled();
		reads.noteReadCursor("ep0.40");
		expect(late).toHaveBeenCalledTimes(1);
	});
});
