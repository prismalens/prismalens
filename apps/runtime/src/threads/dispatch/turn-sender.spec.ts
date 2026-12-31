// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageOrigin } from "@prismalens/wire";
import { createSteerChannel, type QueuePort } from "../../agents/engine/index.js";
import { describe, expect, it } from "vitest";
import { turnSender } from "./turn-sender.js";

type Kind = MessageOrigin["kind"];
const from = (kind: Kind, parts?: Kind[]) => ({
	text: "hi",
	origin: { kind } as MessageOrigin,
	...(parts ? { parts: parts.map((k) => ({ text: "x", origin: { kind: k } as MessageOrigin })) } : {}),
});

/** A run as the engine reads its messages: one line a turn, or with Send now everything waiting. */
function run(opening: Kind) {
	const channel = createSteerChannel();
	const sender = turnSender(from(opening), channel.port);
	const now: unknown[] = [];
	sender.steer?.onNow((l) => now.push(l));
	return {
		send: channel.send,
		person: sender.person,
		nextTurn: () => {
			if (!now.shift()) return void sender.steer?.next();
			while (sender.steer?.next()) {}
		},
	};
}

describe("a turn is the person's when a person's message is in it (B1)", () => {
	it.each([
		["person", true],
		["schedule", false],
		["thread", false],
		["system", false],
	] as const)("a run opened by %s: %s", (kind, expected) => {
		expect(run(kind).person()).toBe(expected);
	});
	it("a message with a person's part among others is the person's", () => {
		expect(turnSender(from("system", ["schedule", "person"]), undefined).person()).toBe(true);
	});
	it("changes with each turn, not when a message starts to wait", () => {
		const r = run("person");
		r.send(from("system"), "queue");
		expect(r.person()).toBe(true);
		r.nextTurn();
		expect(r.person()).toBe(false);
		r.send(from("person"), "queue");
		expect(r.person()).toBe(false);
		r.nextTurn();
		expect(r.person()).toBe(true);
	});
	it("Send now carries what waited: a person's message among them makes the turn theirs", () => {
		const r = run("schedule");
		r.send(from("person"), "queue");
		r.send(from("thread"), "now");
		r.nextTurn();
		expect(r.person()).toBe(true);
		r.send(from("thread"), "now");
		r.nextTurn();
		expect(r.person()).toBe(false);
	});
	it("two Send now messages are two turns", () => {
		const r = run("schedule");
		r.send(from("person"), "now");
		r.send(from("thread"), "now");
		r.nextTurn();
		expect(r.person()).toBe(true);
		r.nextTurn();
		expect(r.person()).toBe(false);
	});
	it("an empty queue at a turn's end changes nothing", () => {
		const r = run("person");
		r.nextTurn();
		expect(r.person()).toBe(true);
	});
	it("a message from the stored queue decides its own turn, and an empty queue changes nothing", async () => {
		const waiting = [from("thread"), from("person"), null];
		const port: QueuePort = {
			claim: async () => waiting.shift() ?? null,
			started: async () => {},
			ended: async () => {},
			onInterrupt: () => () => {},
		};
		const sender = turnSender(from("person"), undefined, port);
		expect(sender.person()).toBe(true);
		expect(await sender.queue?.claim()).toEqual(from("thread"));
		expect(sender.person()).toBe(false);
		await sender.queue?.claim();
		expect(sender.person()).toBe(true);
		expect(await sender.queue?.claim()).toBe(null);
		expect(sender.person()).toBe(true);
	});
});
