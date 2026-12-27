// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { MessageReceiptSchema } from "./message-state.js";

const TS = "2026-12-23T10:00:00.000Z";
const why = (code: string) => ({ code, since: TS, text: "why" });
const base = { id: "m1", thread: "t1", how: "soon", canProveRead: true };

const waiting = {
	...base,
	state: "waiting",
	final: false,
	at: { saved: TS },
	why: why("writing"),
	next: "step",
	can: ["edit", "take_back", "send_now"],
};
const handedOver = {
	...base,
	state: "handed_over",
	final: false,
	at: { saved: TS, handedOver: TS },
	next: "step",
	can: [],
};
const read = {
	...base,
	state: "read",
	final: true,
	at: { saved: TS, handedOver: TS, read: TS },
	next: "none",
	can: [],
};
const unsure = {
	...base,
	state: "unsure",
	final: true,
	at: { saved: TS, handedOver: TS, turnEnded: TS },
	why: why("no_sign"),
	next: "person",
	can: ["send_again"],
};
const notSent = {
	...base,
	state: "not_sent",
	final: true,
	at: { saved: TS },
	why: why("agent_refused"),
	next: "person",
	can: ["send_again"],
};
const takenBack = {
	...base,
	state: "taken_back",
	final: true,
	at: { saved: TS },
	next: "none",
	can: [],
};

const without = (receipt: object, key: string) =>
	Object.fromEntries(Object.entries(receipt).filter(([k]) => k !== key));

const paths = (receipt: unknown) =>
	MessageReceiptSchema.safeParse(receipt).error?.issues.map((i) =>
		i.path.join("."),
	);

describe("MessageReceiptSchema", () => {
	it.each([
		["waiting", waiting],
		["handed_over", handedOver],
		["read", read],
		["unsure", unsure],
		["not_sent", notSent],
		["taken_back", takenBack],
		["kept", { ...unsure, why: why("kept"), can: ["send_now"] }],
	])("accepts a %s receipt", (_state, receipt) => {
		expect(MessageReceiptSchema.parse(receipt)).toEqual(receipt);
	});

	it.each([
		["read from an agent that can't prove it", { ...read, canProveRead: false }, "state"],
		["at.read without the state read", { ...handedOver, at: { ...handedOver.at, read: TS } }, "at.read"],
		["the state read without at.read", { ...read, at: { saved: TS, handedOver: TS } }, "at.read"],
		["a waiting reason of another state", { ...waiting, why: why("no_sign") }, "why"],
		["an unsure reason of another state", { ...unsure, why: why("writing") }, "why"],
		["a not_sent reason of another state", { ...notSent, why: why("no_sign") }, "why"],
		["waiting without a reason", without(waiting, "why"), "why"],
		["unsure without a reason", without(unsure, "why"), "why"],
		["not_sent without a reason", without(notSent, "why"), "why"],
		["a reason on read", { ...read, why: why("writing") }, "why"],
		["handed over without at.handedOver", { ...handedOver, at: { saved: TS } }, "at.handedOver"],
		["a waiting message that ends a wait", { ...waiting, final: true }, "final"],
		["a read message that doesn't end a wait", { ...read, final: false }, "final"],
		["edit on a handed-over message", { ...handedOver, can: ["edit"] }, "can"],
		["take_back on a read message", { ...read, can: ["take_back"] }, "can"],
		["send_again on a waiting message", { ...waiting, can: ["send_again"] }, "can"],
		["sooner on a message not sent as after", { ...waiting, can: ["sooner"] }, "can"],
		["send_again on a message the agent kept", { ...unsure, why: why("kept") }, "can"],
		["send_now on an unsure message the agent didn't keep", { ...unsure, can: ["send_now"] }, "can"],
		["send_again before the agent went on", { ...handedOver, can: ["send_again"] }, "can"],
	])("refuses %s", (_name, receipt, path) => {
		expect(paths(receipt)).toEqual([path]);
	});

	const ended = { ...handedOver.at, turnEnded: TS };
	it.each([
		["its command ran", { ...handedOver.at, commandRun: TS }, true, true],
		["its turn ended after the agent went on", { ...ended, wentOn: TS }, true, true],
		["its turn still runs", handedOver.at, false, false],
		["the agent went on and its turn still runs", { ...handedOver.at, wentOn: TS }, false, false],
		["its turn ended without the read its agent could prove", ended, true, false],
	])("holds a handed-over message's final to its facts: %s", (_name, at, canProveRead, final) => {
		const receipt = { ...handedOver, at, canProveRead };
		expect(paths({ ...receipt, final })).toBeUndefined();
		expect(paths({ ...receipt, final: !final })).toEqual(["final"]);
	});

	it("takes either final when only the agent's ability to show progress decides it", () => {
		const receipt = { ...handedOver, at: ended, canProveRead: false };
		expect(paths({ ...receipt, final: true })).toBeUndefined();
		expect(paths({ ...receipt, final: false })).toBeUndefined();
	});

	it("keeps a message held for the person not final", () => {
		const receipt = { ...waiting, why: why("paused"), next: "person" };
		expect(paths({ ...receipt, final: false })).toBeUndefined();
		expect(paths({ ...receipt, final: true })).toEqual(["final"]);
	});

	it.each([
		["at the top", { ...waiting, extra: 1 }, "", "extra"],
		["in at", { ...waiting, at: { saved: TS, extra: 1 } }, "at", "extra"],
		["in why", { ...waiting, why: { ...why("writing"), extra: 1 } }, "why", "extra"],
	])("refuses an unknown key %s", (_where, receipt, path, key) => {
		const issues = MessageReceiptSchema.safeParse(receipt).error?.issues;
		expect(issues).toMatchObject([
			{ code: "unrecognized_keys", path: path ? [path] : [], keys: [key] },
		]);
	});
});
