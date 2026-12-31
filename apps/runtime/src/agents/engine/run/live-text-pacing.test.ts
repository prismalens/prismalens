// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { LIVE_TEXT_MAX_CHARS } from "@prismalens/wire/schemas";
import { describe, expect, it } from "vitest";
import {
	LIVE_TEXT_GAP_MS,
	LIVE_TEXT_IDLE_MS,
	paceLiveText,
	settledLength,
} from "./live-text-pacing.js";

describe("settledLength", () => {
	it("settles nothing in a paragraph still being written", () => {
		expect(settledLength("The first para")).toBe(0);
		expect(settledLength("One line.\nA second line")).toBe(0);
	});

	it("settles a paragraph at the blank line after it", () => {
		const first = "The first paragraph.\n\n";
		expect(settledLength(`${first}The second`)).toBe(first.length);
	});

	it("settles what stands before a list item once that item's line is whole", () => {
		const before = "Points:\n- one\n";
		expect(settledLength(`${before}- two\n- thr`)).toBe(before.length);
		expect(settledLength("1. first\n2) second\n")).toBe("1. first\n".length);
	});

	it("settles nothing inside an open code fence, however many blank lines it holds", () => {
		const before = "Run this:\n\n";
		expect(settledLength(`${before}\`\`\`sh\nls\n\n- not a list\n`)).toBe(
			before.length,
		);
	});

	it("settles a code fence at the end of its closing line", () => {
		const block = "```sh\nls\n\n```\n";
		expect(settledLength(`${block}after`)).toBe(block.length);
	});

	it("keeps a longer fence open past a shorter run of the same mark and past the other mark", () => {
		const open = "````md\n```\n~~~~\n";
		const closed = `${open}${"`".repeat(4)}\n`;
		expect(settledLength(open)).toBe(0);
		expect(settledLength(closed)).toBe(closed.length);
	});
});

describe("paceLiveText", () => {
	const para = "The first paragraph.\n\n";

	it("releases a first paragraph at once and asks to be woken for the idle flush of the rest", () => {
		expect(
			paceLiveText(
				{ text: `${para}More`, sent: 0, lastSentAt: null, lastChunkAt: 1_000 },
				1_000,
			),
		).toEqual({ release: para.length, wakeAt: 1_000 + LIVE_TEXT_IDLE_MS });
	});

	it("holds a second paragraph until the gap since the last release has passed", () => {
		const text = `${para}${para}`;
		const s = { text, sent: para.length, lastSentAt: 1_000, lastChunkAt: 1_100 };
		expect(paceLiveText(s, 1_100)).toEqual({
			release: null,
			wakeAt: 1_000 + LIVE_TEXT_GAP_MS,
		});
		expect(paceLiveText(s, 1_000 + LIVE_TEXT_GAP_MS)).toEqual({
			release: text.length,
			wakeAt: null,
		});
	});

	it("releases an unfinished last line once no chunk has come for the idle time", () => {
		const text = `${para}A slow last line`;
		const s = { text, sent: para.length, lastSentAt: 1_000, lastChunkAt: 2_000 };
		expect(paceLiveText(s, 2_000 + LIVE_TEXT_IDLE_MS - 1)).toEqual({
			release: null,
			wakeAt: 2_000 + LIVE_TEXT_IDLE_MS,
		});
		expect(paceLiveText(s, 2_000 + LIVE_TEXT_IDLE_MS)).toEqual({
			release: text.length,
			wakeAt: null,
		});
	});

	it("has nothing to release and no wake when everything was sent", () => {
		expect(
			paceLiveText(
				{ text: para, sent: para.length, lastSentAt: 0, lastChunkAt: 0 },
				10_000,
			),
		).toEqual({ release: null, wakeAt: null });
	});

	it("past the cap releases up to the last block boundary under it and then nothing more", () => {
		const block = `${"x".repeat(999)}\n\n`;
		const under = block.repeat(Math.floor(LIVE_TEXT_MAX_CHARS / block.length));
		const text = under + "y".repeat(LIVE_TEXT_MAX_CHARS);
		const idleAt = LIVE_TEXT_IDLE_MS * 2;
		expect(
			paceLiveText({ text, sent: 0, lastSentAt: null, lastChunkAt: 0 }, idleAt),
		).toEqual({ release: under.length, wakeAt: null });
		expect(
			paceLiveText(
				{ text, sent: under.length, lastSentAt: idleAt, lastChunkAt: 0 },
				idleAt * 2,
			),
		).toEqual({ release: null, wakeAt: null });
	});
});
