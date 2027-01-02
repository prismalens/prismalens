// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	cutInByAgent,
	joinsLine,
	mayGo,
	queueOrder,
	sentNowByPerson,
	turnsOf,
} from "./line-order.js";

const PERSON = JSON.stringify({ kind: "person" });
const AGENT = JSON.stringify({ kind: "thread", id: "t-1" });
const NOW = new Date("2026-01-01T00:00:00.000Z");

interface Waiting {
	id: string;
	ordinal: number;
	place: number | null;
	nowOrder: number | null;
	nowBy: string | null;
	editId: string | null;
	passesHold: boolean;
	dueAt: Date | null;
	extras: string | null;
}

const item = (id: string, ordinal: number, over: Partial<Waiting> = {}) => ({
	id,
	ordinal,
	place: null,
	nowOrder: null,
	nowBy: null,
	editId: null,
	passesHold: false,
	dueAt: null,
	extras: null,
	...over,
});
const cut = (id: string, nowOrder: number) =>
	item(id, 0, { nowOrder, nowBy: AGENT });
const pressed = (id: string, nowOrder: number) =>
	item(id, 0, { nowOrder, nowBy: PERSON, passesHold: true });
const ids = (line: { id: string }[]) => line.map((i) => i.id);

describe("who sent a message now", () => {
	it("is an agent when its Send now came from a thread", () => {
		expect(cutInByAgent(cut("a", 1))).toBe(true);
	});

	it("is not an agent when a person pressed Send now", () => {
		expect(cutInByAgent(pressed("a", 1))).toBe(false);
	});

	it("is nobody for a message that waits its turn", () => {
		expect(cutInByAgent(item("a", 1))).toBe(false);
	});

	it("is the person while no Stop has held their Send now", () => {
		expect(sentNowByPerson(pressed("a", 1))).toBe(true);
	});

	it("is no longer the person once a Stop held their Send now", () => {
		expect(sentNowByPerson({ ...pressed("a", 1), passesHold: false })).toBe(
			false,
		);
	});
});

describe("the order of the line", () => {
	it("puts a person's Send now first, then an agent's, then the rest as stored", () => {
		const line = [item("late", 2), cut("agent", 2), item("early", 1), pressed("person", 3)];
		expect(ids([...line].sort(queueOrder))).toEqual([
			"person",
			"agent",
			"early",
			"late",
		]);
	});

	it("keeps messages sent now in the order they were asked", () => {
		expect(ids([cut("second", 2), cut("first", 1)].sort(queueOrder))).toEqual([
			"first",
			"second",
		]);
	});

	it("goes by the place a person moved a message to", () => {
		const line = [item("a", 1), item("b", 2, { place: 0 })];
		expect(ids(line.sort(queueOrder))).toEqual(["b", "a"]);
	});
});

describe("the turns the line takes", () => {
	const line = [item("m1", 1), item("m2", 2), cut("c1", 1), cut("c2", 2)];

	it("lets an ordinary message go between two agents' cut-ins", () => {
		expect(ids(turnsOf(line, false))).toEqual(["c1", "m1", "c2", "m2"]);
	});

	it("starts with an ordinary message when a cut-in went last", () => {
		expect(ids(turnsOf(line, true))).toEqual(["m1", "c1", "m2", "c2"]);
	});

	it("puts a person's Send now before both, and a cut-in after it", () => {
		expect(ids(turnsOf([...line, pressed("p", 3)], true))).toEqual([
			"p",
			"c1",
			"m1",
			"c2",
			"m2",
		]);
	});
});

describe("the messages that may go now", () => {
	const at = {
		held: false,
		pastHold: false,
		lastCut: false,
		running: true,
		now: NOW,
	};

	it("are the whole line in its order when nothing stops one", () => {
		expect(ids(mayGo([cut("c", 1), item("m", 1)], at))).toEqual(["c", "m"]);
	});

	it("leave out one being edited", () => {
		expect(
			ids(mayGo([item("edited", 1, { editId: "e" }), item("m", 2)], at)),
		).toEqual(["m"]);
	});

	it("are only those that pass the hold on a held line", () => {
		expect(
			ids(mayGo([pressed("p", 1), item("m", 1)], { ...at, held: true })),
		).toEqual(["p"]);
	});

	it("are the whole line when the pass goes past the hold", () => {
		expect(
			ids(mayGo([item("m", 1)], { ...at, held: true, pastHold: true })),
		).toEqual(["m"]);
	});

	it("put every ordinary message before the next cut-in after a cut-in went", () => {
		expect(
			ids(
				mayGo([cut("c", 1), item("m1", 1), item("m2", 2)], {
					...at,
					lastCut: true,
				}),
			),
		).toEqual(["m1", "m2", "c"]);
	});

	it("leave out one that is not due", () => {
		const later = new Date(NOW.getTime() + 1);
		expect(
			ids(mayGo([item("later", 1, { dueAt: later }), item("m", 2)], at)),
		).toEqual(["m"]);
	});

	it("include one due at this moment", () => {
		expect(ids(mayGo([item("due", 1, { dueAt: NOW })], at))).toEqual(["due"]);
	});

	it("leave out one that waits for a run while there is none", () => {
		const waits = item("update", 1, {
			extras: JSON.stringify({ waitForRun: true }),
		});
		expect(ids(mayGo([waits, item("m", 2)], { ...at, running: false }))).toEqual(
			["m"],
		);
		expect(ids(mayGo([waits, item("m", 2)], at))).toEqual(["update", "m"]);
	});
});

describe("a message sent to a thread", () => {
	const idle = {
		waits: false,
		live: false,
		held: false,
		sender: "person" as const,
		closing: false,
	};

	it("does not wait in line on an idle thread with an empty line", () => {
		expect(joinsLine(idle)).toBe(false);
	});

	it("waits in line behind what already waits", () => {
		expect(joinsLine({ ...idle, waits: true })).toBe(true);
	});

	it("waits in line on a thread that works", () => {
		expect(joinsLine({ ...idle, live: true })).toBe(true);
	});

	it("waits on a held line when an agent sent it", () => {
		expect(joinsLine({ ...idle, held: true, sender: "thread" })).toBe(true);
	});

	it("does not wait on a held, empty line when the person sent it", () => {
		expect(joinsLine({ ...idle, held: true })).toBe(false);
	});

	it("waits while the last run's job still closes", () => {
		expect(joinsLine({ ...idle, closing: true })).toBe(true);
	});
});
