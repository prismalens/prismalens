// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageOrigin } from "@prismalens/wire";
import type { QueuePort } from "../../agents/engine/index.js";
import { describe, expect, it } from "vitest";
import { turnSender } from "./turn-sender.js";

type Kind = MessageOrigin["kind"];
const from = (kind: Kind, parts?: Kind[]) => ({
	text: "hi",
	origin: { kind } as MessageOrigin,
	...(parts ? { parts: parts.map((k) => ({ text: "x", origin: { kind: k } as MessageOrigin })) } : {}),
});

describe("a turn is the person's when a person's message is in it (B1)", () => {
	it.each([
		["person", true],
		["schedule", false],
		["thread", false],
		["system", false],
	] as const)("a run opened by %s: %s", (kind, expected) => {
		expect(turnSender(from(kind)).person()).toBe(expected);
	});
	it("a message with a person's part among others is the person's", () => {
		expect(turnSender(from("system", ["schedule", "person"])).person()).toBe(true);
	});
	it("a message from the stored queue decides its own turn, and an empty queue changes nothing", async () => {
		const waiting = [from("thread"), from("person"), null];
		const port: QueuePort = {
			claim: async () => waiting.shift() ?? null,
			started: async () => {},
			ended: async () => {},
			onInterrupt: () => () => {},
		};
		const sender = turnSender(from("person"), port);
		expect(sender.person()).toBe(true);
		expect(await sender.queue?.claim()).toEqual(from("thread"));
		expect(sender.person()).toBe(false);
		await sender.queue?.claim();
		expect(sender.person()).toBe(true);
		expect(await sender.queue?.claim()).toBe(null);
		expect(sender.person()).toBe(true);
	});
});
