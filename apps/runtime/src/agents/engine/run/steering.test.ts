// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	afterGive,
	afterSign,
	afterTurn,
	atWork,
	begun,
	gaveUp,
	giving,
	kept,
	mayGive,
	NOT_STEERING,
	recalled,
	type Steering,
	stopped,
	stored,
} from "./steering.js";

const working: Steering = { turn: 7, atWork: true, given: null, read: [] };
const given = (over: Partial<NonNullable<Steering["given"]>> = {}): Steering => ({
	...working,
	given: { id: "m1", nth: 1, held: false, ...over },
});
const held = (over: Partial<NonNullable<Steering["given"]>> = {}) =>
	given({ held: true, ...over });

describe("a turn that can take messages while the agent works", () => {
	it("takes none until the agent did something", () => {
		const started = begun(NOT_STEERING, 7);
		expect(started).toEqual({ turn: 7, atWork: false, given: null, read: [] });
		expect(mayGive(started, false)).toBe(false);
	});

	it("takes the next one once the agent works", () => {
		expect(atWork(begun(NOT_STEERING, 7))).toEqual(working);
		expect(mayGive(working, false)).toBe(true);
	});

	it("has nothing to note when the agent was already at work, or no turn runs", () => {
		expect(atWork(working)).toBeNull();
		expect(atWork(NOT_STEERING)).toBeNull();
	});

	it("takes one message at a time", () => {
		expect(mayGive(giving(working, "m1", 1), false)).toBe(false);
	});

	it("takes none while a question is open", () => {
		expect(mayGive(working, true)).toBe(false);
	});

	it("takes none once it is being stopped", () => {
		expect(stopped(working)).toEqual({ ...working, turn: null });
		expect(mayGive(stopped(working), false)).toBe(false);
	});

	it("takes no more after a hand-over into it could not be made", () => {
		expect(gaveUp(working, 7)).toEqual({ ...working, turn: null });
	});

	it("goes on taking them when the failed hand-over was for an earlier turn", () => {
		expect(gaveUp(working, 6)).toEqual(working);
	});
});

describe("a message given to Claude Code, which tells of each message's life", () => {
	it("is held unread once Claude Code says it queued it", () => {
		expect(
			afterSign(given(), "lifecycle", { lifecycle: "queued", uuid: "u1" }),
		).toEqual({ next: held({ uuid: "u1" }), took: "m1" });
	});

	it("is read once Claude Code says it started the one it queued", () => {
		expect(
			afterSign(held({ uuid: "u1" }), "lifecycle", {
				lifecycle: "started",
				uuid: "u1",
			}),
		).toEqual({ next: { ...working, read: ["m1"] }, read: "m1" });
	});

	it("is not read by the start of another message", () => {
		const s = held({ uuid: "u1" });
		expect(
			afterSign(s, "lifecycle", { lifecycle: "started", uuid: "u2" }),
		).toEqual({ next: s });
	});

	it("keeps its own id when a second message is queued", () => {
		const s = held({ uuid: "u1" });
		expect(
			afterSign(s, "lifecycle", { lifecycle: "queued", uuid: "u2" }),
		).toEqual({ next: s });
	});

	it("is not read by a model request's usage", () => {
		const s = held({ uuid: "u1" });
		expect(afterSign(s, "lifecycle", { usage: true })).toEqual({ next: s });
	});

	it("is not acted on as read once the turn is being stopped", () => {
		const s = stopped(held({ uuid: "u1" }));
		expect(
			afterSign(s, "lifecycle", { lifecycle: "started", uuid: "u1" }),
		).toEqual({ next: s });
	});
});

describe("a message given to an agent that tells by a model request's usage", () => {
	it("is held unread once the agent took it", () => {
		expect(
			afterGive(given(), { nth: 1, turn: 7 }, "usage", "injected"),
		).toEqual({ next: held(), took: "m1" });
	});

	it("is read at the next usage the agent reports", () => {
		expect(afterSign(held(), "usage", { usage: true })).toEqual({
			next: { ...working, read: ["m1"] },
			read: "m1",
		});
	});

	it("is not read by a usage reported before the agent took it", () => {
		expect(afterSign(given(), "usage", { usage: true })).toEqual({
			next: given(),
		});
	});

	it("is not read by Claude Code's messages", () => {
		expect(
			afterSign(held(), "usage", { lifecycle: "started", uuid: "u1" }),
		).toEqual({ next: held() });
	});

	it("has nothing to read when no message was given", () => {
		expect(afterSign(working, "usage", { usage: true })).toEqual({
			next: working,
		});
	});
});

describe("the agent's answer to a hand-over", () => {
	const gave = { nth: 1, turn: 7 };

	it("leaves the message given, for Claude Code to tell of, when it took it", () => {
		expect(afterGive(given(), gave, "lifecycle", "injected")).toEqual({
			next: given(),
		});
	});

	it.each(["refused", "promptRequired"] as const)("gives the message back and ends steering into the turn when it is %s", (answer) => {
		expect(afterGive(given(), gave, "usage", answer)).toEqual({
			next: { ...working, turn: null },
			back: "m1",
		});
	});

	it("gives the message back without touching a later turn", () => {
		expect(
			afterGive({ ...given(), turn: 8 }, gave, "usage", "refused"),
		).toEqual({ next: { ...working, turn: 8 }, back: "m1" });
	});

	it("leaves the message given when the turn ended before any answer", () => {
		expect(afterGive(given(), gave, "usage", null)).toEqual({ next: given() });
	});

	it("changes nothing for a message Claude Code already said it holds", () => {
		const s = held({ uuid: "u1" });
		expect(afterGive(s, gave, "lifecycle", "refused")).toEqual({ next: s });
	});

	it("changes nothing when it answers an earlier hand-over", () => {
		const s = given({ id: "m2", nth: 2 });
		expect(afterGive(s, gave, "usage", "refused")).toEqual({ next: s });
	});
});

describe("a Send now for a message the agent may have", () => {
	it("may take one the agent was never given", () => {
		expect(recalled(held(), "m2")).toEqual({ next: held(), free: true });
	});

	it("may take one the agent holds unread, which is then not read", () => {
		expect(recalled(held(), "m1")).toEqual({
			next: held({ recalled: "unread" }),
			free: true,
		});
	});

	it("may not take one the agent was given and has not said it holds", () => {
		expect(recalled(given(), "m1")).toEqual({ next: given(), free: false });
	});

	it("may not take one the agent read", () => {
		const s = { ...working, read: ["m1"] };
		expect(recalled(s, "m1")).toEqual({ next: s, free: false });
	});

	it("notes a reading that comes while it is asked back, without acting on it", () => {
		expect(
			afterSign(held({ recalled: "unread" }), "usage", { usage: true }),
		).toEqual({ next: held({ recalled: "read" }) });
	});

	it("keeps an earlier reading when it is asked back a second time", () => {
		const s = held({ recalled: "read" });
		expect(recalled(s, "m1")).toEqual({ next: s, free: true });
	});
});

describe("a Send now that did not stop the turn", () => {
	it("leaves the message with the agent, unread", () => {
		expect(kept(held({ recalled: "unread" }), "m1")).toEqual({ next: held() });
	});

	it("acts on the reading that came while it was asked back", () => {
		expect(kept(held({ recalled: "read" }), "m1")).toEqual({
			next: { ...working, read: ["m1"] },
			read: "m1",
		});
	});

	it("does not act on that reading once the turn is being stopped", () => {
		expect(kept(stopped(held({ recalled: "read" })), "m1")).toEqual({
			next: stopped(held()),
		});
	});

	it("changes nothing for another message, or one not asked back", () => {
		const s = held({ recalled: "unread" });
		expect(kept(s, "m2")).toEqual({ next: s });
		expect(kept(held(), "m1")).toEqual({ next: held() });
	});
});

describe("the end of the agent's turn", () => {
	it("gives back a message the agent held unread", () => {
		expect(afterTurn(held())).toEqual({
			next: { ...working, turn: null },
			back: "m1",
		});
	});

	it("counts a message the agent never told of as maybe read", () => {
		expect(afterTurn(given())).toEqual({
			next: { ...working, turn: null },
			mayHaveRead: "m1",
		});
	});

	it("has nothing to settle when no message was given", () => {
		expect(afterTurn(working)).toEqual({ next: { ...working, turn: null } });
	});

	it("forgets a read message once its row was written", () => {
		expect(stored({ ...working, read: ["m1", "m2"] }, "m1")).toEqual({
			...working,
			read: ["m2"],
		});
	});
});
