// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadJobData, MessagePart } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { batchOf, jobMessage, openingOrigin, pressedByPerson } from "./message-origin.js";
import { CONTINUE_TEXT } from "./restart-recovery.js";

type Resume = NonNullable<ThreadJobData["resume"]>;
const resume = (more: Partial<Resume>) => ({ text: "hi", ...more }) as Resume;
const data = (more: Partial<ThreadJobData>) =>
	more as ThreadJobData;

describe("pressedByPerson", () => {
	const turn = { id: "t2", retries: 0 };
	it.each([
		["the turn a Resume ran again as it was", { turn, pressedTurn: "t2" }, true],
		["a later turn that carries the earlier mark", { turn, pressedTurn: "t1" }, false],
		["a job with neither", {}, false],
		["a Retry now", { resume: resume({ cause: "retry" }) }, true],
	])("reads %s", (_, job, pressed) => {
		expect(pressedByPerson(data(job))).toBe(pressed);
	});
});

describe("jobMessage", () => {
	it("takes the recorded sender, whatever the text says", () => {
		const text = "[Message from X (/threads/y)] hi";
		expect(jobMessage(resume({ text, origin: { kind: "person" } }))).toEqual({
			text,
			origin: { kind: "person" },
		});
	});

	it("reads an old envelope as another thread's and cuts it from the text", () => {
		expect(
			jobMessage(resume({ text: "[Message from Peer (/threads/p1)] hi" })),
		).toEqual({
			text: "hi",
			origin: { kind: "thread", id: "p1", name: "Peer", link: "/threads/p1" },
		});
	});

	it("reads an old restart note as PrismaLens's", () => {
		expect(jobMessage(resume({ text: CONTINUE_TEXT })).origin).toEqual({
			kind: "system",
		});
	});

	it("never reads an old wake's message as a person's", () => {
		expect(
			jobMessage(resume({ text: "check it", wakeId: "w1" })).origin,
		).toEqual({ kind: "system" });
	});
});

describe("openingOrigin", () => {
	const thread = { byAgent: true } as ThreadJobData["thread"];

	it.each<[string, Partial<ThreadJobData>, string]>([
		["the recorded sender first", { origin: { kind: "pr" }, startedBy: "schedule" }, "pr"],
		["a thread an agent started", { thread, startedBy: "schedule" }, "thread"],
		["a person's own run on an agent's thread", { thread, startedBy: "person" }, "person"],
		["a schedule's run", { startedBy: "schedule" }, "schedule"],
		["a run a person started", { startedBy: "person" }, "person"],
	])("names %s", (_, more, kind) => {
		expect(openingOrigin(data(more))).toEqual({ kind });
	});
});

describe("batchOf", () => {
	const a: MessagePart = { origin: { kind: "schedule", id: "1", name: "a" }, text: "A" };
	const b: MessagePart = { origin: { kind: "schedule", id: "2", name: "b" }, text: "B" };
	const mine: MessagePart = { origin: { kind: "person" }, text: "C" };

	it("is the one message itself, with its whole sender and no parts", () => {
		expect(batchOf([a], "system")).toEqual({ text: "A", origin: a.origin });
	});

	it("keeps each part of one kind, under that kind", () => {
		expect(batchOf([a, b], "system")).toEqual({
			text: "A\n\nB",
			origin: { kind: "schedule" },
			parts: [a, b],
		});
	});

	it("is one person's text with no parts when every part is the person's", () => {
		expect(batchOf([mine, mine], "system")).toEqual({
			text: "C\n\nC",
			origin: { kind: "person" },
		});
	});

	it.each<"person" | "system">(["person", "system"])(
		"puts a mixed batch under %s and keeps each part",
		(mixed) => {
			expect(batchOf([a, mine], mixed)).toEqual({
				text: "A\n\nC",
				origin: { kind: mixed },
				parts: [a, mine],
			});
		},
	);
});
