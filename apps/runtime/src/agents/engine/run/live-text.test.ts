// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LiveText } from "@prismalens/wire/schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcpAdapter } from "../adapter/acp-adapter.js";
import { type HeldText, LiveTextPacer, withHeldText } from "./live-text.js";
import { LIVE_TEXT_GAP_MS, LIVE_TEXT_IDLE_MS } from "./live-text-pacing.js";

const SECRET = "ghp_0123456789abcdefghij";
const START = new Date("2026-07-01T00:00:00.000Z");

describe("LiveTextPacer", () => {
	let frames: LiveText[];
	let pacer: LiveTextPacer;
	const text = (t: string, secrets: string[] = []): HeldText => ({
		lane: "text",
		text: t,
		seq: 7,
		secrets,
	});
	const shown = () => frames.map((f) => f.text);

	beforeEach(() => {
		vi.useFakeTimers({ now: START });
		frames = [];
		pacer = new LiveTextPacer((f) => frames.push(f), [SECRET]);
	});
	afterEach(() => {
		pacer.stop();
		vi.useRealTimers();
	});

	it("sends a paragraph once its blank line has arrived, as the whole text so far with the lane, seq and time", () => {
		pacer.take(text("The first para"));
		pacer.take(text("The first paragraph.\n\nThe sec"));
		expect(frames).toEqual([]);
		vi.advanceTimersByTime(LIVE_TEXT_GAP_MS);
		expect(frames).toEqual([
			{
				lane: "text",
				text: "The first paragraph.\n\n",
				seq: 7,
				ts: new Date(START.getTime() + LIVE_TEXT_GAP_MS).toISOString(),
			},
		]);
	});

	it("sends two paragraphs that arrive inside one gap as two frames, the second when the gap ends", () => {
		pacer.take(text("One.\n\n"));
		vi.advanceTimersByTime(LIVE_TEXT_GAP_MS / 2);
		pacer.take(text("One.\n\nTwo.\n\n"));
		expect(shown()).toEqual(["One.\n\n"]);
		vi.advanceTimersByTime(LIVE_TEXT_GAP_MS / 2);
		expect(shown()).toEqual(["One.\n\n", "One.\n\nTwo.\n\n"]);
	});

	it("sends a last line with no block end once the lane has been idle", () => {
		pacer.take(text("A slow last line"));
		vi.advanceTimersByTime(LIVE_TEXT_IDLE_MS - 1);
		expect(frames).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(shown()).toEqual(["A slow last line"]);
	});

	it("sends one empty frame when the lane's event takes text that was shown, and none for text never shown", () => {
		pacer.take(text("Shown.\n\n"));
		pacer.take(text(""));
		expect(shown()).toEqual(["Shown.\n\n", ""]);
		pacer.take({ lane: "thought", text: "never shown", seq: 8, secrets: [] });
		pacer.take({ lane: "thought", text: "", seq: 8, secrets: [] });
		vi.advanceTimersByTime(LIVE_TEXT_IDLE_MS);
		expect(shown()).toEqual(["Shown.\n\n", ""]);
	});

	it("sends nothing after the lane's event took the text, though a wake was pending", () => {
		pacer.take(text("Half a line"));
		pacer.take(text(""));
		vi.advanceTimersByTime(LIVE_TEXT_IDLE_MS * 2);
		expect(frames).toEqual([]);
	});

	it("never shows a secret split across two chunks: the first half is held back, the whole is redacted", () => {
		const half = SECRET.slice(0, 10);
		pacer.take(text(`The token is ${half}`));
		vi.advanceTimersByTime(LIVE_TEXT_IDLE_MS);
		expect(shown()).toEqual(["The token is "]);
		pacer.take(text(`The token is ${SECRET} and more.\n\n`));
		vi.advanceTimersByTime(LIVE_TEXT_GAP_MS);
		expect(shown()).toEqual([
			"The token is ",
			"The token is [redacted] and more.\n\n",
		]);
		expect(shown().join("")).not.toContain(half);
	});

	it("redacts a secret whose first half a tool call's step took and whose rest starts the next text", () => {
		const half = SECRET.slice(0, 10);
		pacer.take(text(`The token is ${half}`));
		vi.advanceTimersByTime(LIVE_TEXT_IDLE_MS);
		pacer.take(text(""));
		pacer.take(text(`${SECRET.slice(10)} and more.\n\n`));
		vi.advanceTimersByTime(LIVE_TEXT_GAP_MS);
		expect(shown()).toEqual(["The token is ", "", "[redacted] and more.\n\n"]);
	});

	it("shows the next text as written when it does not finish the secret the last step's end began", () => {
		pacer.take(text(`Use ${SECRET.slice(0, 3)}`));
		pacer.take(text(""));
		pacer.take(text("ost of it.\n\n"));
		vi.advanceTimersByTime(LIVE_TEXT_GAP_MS);
		expect(shown()).toEqual(["ost of it.\n\n"]);
	});

	it("stops a frame that redaction made longer than the cap at the last block boundary under it", () => {
		pacer.take(text("s3\n\n".repeat(12_000), ["s3"]));
		expect(shown()).toEqual(["[redacted]\n\n".repeat(8_333)]);
	});

	it("redacts a secret only the adapter knows", () => {
		pacer.take(text("Key: hunter2hunter2.\n\n", ["hunter2hunter2"]));
		expect(shown()).toEqual(["Key: [redacted].\n\n"]);
	});
});

describe("AcpAdapter live text", () => {
	const ctx = {
		runId: "11111111-1111-4111-8111-111111111111",
		branchId: "run",
		seqStart: 5,
	};
	const chunk = (t: string) => ({
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: t },
	});
	const thought = (t: string) => ({
		sessionUpdate: "agent_thought_chunk",
		content: { type: "text", text: t },
	});

	it("tells the port the whole reply after each chunk, with the seq its step then takes, and empty once flushed", () => {
		const held: HeldText[] = [];
		const adapter = new AcpAdapter({
			...ctx,
			outputSecrets: ["s3cret"],
			onLiveText: (h) => held.push(h),
		});
		adapter.events(chunk("Hello "));
		adapter.events(chunk("there"));
		const step = adapter.flushText();
		expect(held).toEqual([
			{ lane: "text", text: "Hello ", seq: 5, secrets: ["s3cret"] },
			{ lane: "text", text: "Hello there", seq: 5, secrets: ["s3cret"] },
			{ lane: "text", text: "", seq: 5, secrets: ["s3cret"] },
		]);
		expect(step).toMatchObject({ kind: "agent_step", seq: 5, text: "Hello there" });
	});

	it("tells thinking on its own lane, and gives the reply the seq after the held thinking's", () => {
		const held: HeldText[] = [];
		const adapter = new AcpAdapter({ ...ctx, onLiveText: (h) => held.push(h) });
		adapter.events(chunk("Reply"));
		adapter.events(thought("Hmm"));
		adapter.events(chunk(" goes on"));
		expect(held.map((h) => [h.lane, h.text, h.seq])).toEqual([
			["text", "Reply", 5],
			["thought", "Hmm", 5],
			// The thinking left as event 5 before this chunk was added.
			["thought", "", 5],
			["text", "Reply goes on", 6],
		]);
	});

	it("tells the reply empty when a tool call's step takes it", () => {
		const held: HeldText[] = [];
		const adapter = new AcpAdapter({ ...ctx, onLiveText: (h) => held.push(h) });
		adapter.events(chunk("Looking."));
		const [step] = adapter.events({
			sessionUpdate: "tool_call",
			toolCallId: "call-1",
			title: "ls",
			status: "pending",
		});
		expect(held.map((h) => h.text)).toEqual(["Looking.", ""]);
		expect(step).toMatchObject({ kind: "agent_step", text: "Looking." });
	});

	it("tells nothing of a sub-agent's words", () => {
		const held: HeldText[] = [];
		const adapter = new AcpAdapter({ ...ctx, onLiveText: (h) => held.push(h) });
		adapter.events(chunk("child words"), "child-session");
		expect(held).toEqual([]);
	});

	it("takes its port from the async context it is built in when none is passed", async () => {
		const held: HeldText[] = [];
		const adapter = await withHeldText(
			(h) => held.push(h),
			async () => {
				await Promise.resolve();
				return new AcpAdapter(ctx);
			},
		);
		adapter.events(chunk("Hi"));
		expect(held).toEqual([{ lane: "text", text: "Hi", seq: 5, secrets: [] }]);
	});
});
