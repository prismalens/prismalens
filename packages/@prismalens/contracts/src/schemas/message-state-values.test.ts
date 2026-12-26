// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	handedOverLine,
	isMessageFinal,
	MESSAGE_CHANGE_REFUSALS,
	MESSAGE_MOVES,
	MESSAGE_STATES,
	messageActions,
	moveAtTurnEnd,
	moveMessage,
	NOT_SENT_REASONS,
	SEND_REFUSALS,
	UNSURE_REASONS,
	WAITING_REASONS,
} from "./message-state-values.js";

const STATES = [
	"waiting",
	"handed_over",
	"read",
	"unsure",
	"not_sent",
	"taken_back",
] as const;
const MOVES = [
	"hand_over",
	"give_back",
	"prove_read",
	"lose_proof",
	"hand_again",
	"prevent",
	"take_back",
	"undo_take_back",
] as const;

describe("moveMessage", () => {
	it("knows the six states and the eight moves", () => {
		expect([...MESSAGE_STATES]).toEqual([...STATES]);
		expect(Object.keys(MESSAGE_MOVES).sort()).toEqual([...MOVES].sort());
	});

	// state, then the result of each move in the order of MOVES
	const table = [
		["waiting", ["handed_over", null, null, null, null, "not_sent", "taken_back", null]],
		["handed_over", [null, "waiting", "read", "unsure", null, "not_sent", null, null]],
		["read", [null, null, null, null, null, null, null, null]],
		["unsure", [null, null, "read", null, "handed_over", null, null, null]],
		["not_sent", [null, null, null, null, null, null, null, null]],
		["taken_back", [null, null, null, null, null, null, null, "waiting"]],
	] as const;
	const cells = table.flatMap(([state, row]) =>
		row.map((to, i) => [state, MOVES[i], to] as const),
	);

	it.each(cells)("%s + %s gives %s", (state, move, to) => {
		expect(moveMessage(state, move)).toBe(to);
	});
});

describe("moveAtTurnEnd", () => {
	// wentOn, commandRun, canShowProgress, the move for a handed-over message
	const handedOver = [
		[false, false, true, "lose_proof"],
		[false, false, false, null],
		[true, false, true, null],
		[true, false, false, null],
		[false, true, true, null],
		[false, true, false, null],
		[true, true, true, null],
		[true, true, false, null],
	] as const;

	it.each(handedOver)(
		"handed over, wentOn %s, commandRun %s, canShowProgress %s: %s",
		(wentOn, commandRun, canShowProgress, move) => {
			expect(
				moveAtTurnEnd({
					state: "handed_over",
					wentOn,
					commandRun,
					canShowProgress,
				}),
			).toBe(move);
		},
	);

	it.each(["waiting", "read", "unsure", "not_sent", "taken_back"] as const)(
		"%s is not moved by a turn's end",
		(state) => {
			expect(
				moveAtTurnEnd({
					state,
					wentOn: false,
					commandRun: false,
					canShowProgress: true,
				}),
			).toBeNull();
		},
	);
});

describe("isMessageFinal", () => {
	// turnEnded, wentOn, commandRun, canShowProgress, final for a handed-over one
	const handedOver = [
		[false, false, false, false, false],
		[false, false, false, true, false],
		[false, false, true, false, true],
		[false, false, true, true, true],
		[false, true, false, false, false],
		[false, true, false, true, false],
		[false, true, true, false, true],
		[false, true, true, true, true],
		[true, false, false, false, true],
		[true, false, false, true, false],
		[true, false, true, false, true],
		[true, false, true, true, true],
		[true, true, false, false, true],
		[true, true, false, true, true],
		[true, true, true, false, true],
		[true, true, true, true, true],
	] as const;

	it.each(handedOver)(
		"handed over, turnEnded %s, wentOn %s, commandRun %s, canShowProgress %s: %s",
		(turnEnded, wentOn, commandRun, canShowProgress, final) => {
			expect(
				isMessageFinal({
					state: "handed_over",
					turnEnded,
					wentOn,
					commandRun,
					canShowProgress,
				}),
			).toBe(final);
		},
	);

	// Each with the facts that would give a handed-over message the opposite answer.
	const others = [
		["waiting", true, true, true, true, false],
		["read", false, false, false, true, true],
		["unsure", false, false, false, true, true],
		["not_sent", false, false, false, true, true],
		["taken_back", false, false, false, true, true],
	] as const;

	it.each(others)(
		"%s, turnEnded %s, wentOn %s, commandRun %s, canShowProgress %s: %s",
		(state, turnEnded, wentOn, commandRun, canShowProgress, final) => {
			expect(
				isMessageFinal({
					state,
					turnEnded,
					wentOn,
					commandRun,
					canShowProgress,
				}),
			).toBe(final);
		},
	);
});

describe("messageActions", () => {
	const cases = [
		["waiting", "soon", false, ["edit", "take_back", "send_now"]],
		["waiting", "after", false, ["edit", "take_back", "send_now", "sooner"]],
		["waiting", "interrupt", false, ["edit", "take_back", "send_now"]],
		["handed_over", "soon", false, []],
		["handed_over", "after", false, []],
		["handed_over", "interrupt", false, []],
		["handed_over", "soon", true, ["send_again"]],
		["handed_over", "after", true, ["send_again"]],
		["read", "soon", false, []],
		["read", "after", true, []],
		["unsure", "soon", false, ["send_again", "dismiss"]],
		["unsure", "after", false, ["send_again", "dismiss"]],
		["not_sent", "soon", false, ["send_again", "copy", "dismiss"]],
		["not_sent", "after", false, ["send_again", "copy", "dismiss"]],
		["taken_back", "soon", false, ["undo"]],
		["taken_back", "after", false, ["undo"]],
	] as const;

	it.each(cases)(
		"%s sent as %s, wentOn %s, can %j",
		(state, how, wentOn, can) => {
			expect(messageActions({ state, how, wentOn })).toEqual(can);
		},
	);

	it.each(["soon", "after"] as const)("offers only Send now for a message sent as %s that its agent kept", (how) => {
		expect(messageActions({ state: "unsure", how, wentOn: false, kept: true })).toEqual(["send_now"]);
	});
});

describe("reasons", () => {
	it("needs the person for exactly these codes", () => {
		const needing = Object.entries(WAITING_REASONS)
			.filter(([, reason]) => reason.needsPerson)
			.map(([code]) => code);
		expect(needing.sort()).toEqual(
			[
				"above_limit",
				"expired",
				"origin_refused",
				"paused",
				"person",
				"project",
				"revoked",
				"scope",
			].sort(),
		);
	});
});

describe("words that take facts", () => {
	const person = { agent: "Claude", reader: "person" } as const;
	const caller = { agent: "Claude", reader: "caller" } as const;

	it("says when a usage limit lifts, if it is known", () => {
		expect(
			WAITING_REASONS.usage_limit.words({ ...person, until: "15:00" }),
		).toBe("At the usage limit until 15:00");
		expect(WAITING_REASONS.usage_limit.words(person)).toBe(
			"At the usage limit",
		);
	});

	it.each([
		[1, "Behind 1 other"],
		[2, "Behind 2 others"],
	])("counts %s ahead", (ahead, words) => {
		expect(WAITING_REASONS.behind.words({ ...person, ahead })).toBe(words);
	});

	it.each([
		[person, "Waits for this turn, as you chose"],
		[caller, "Waits for this turn to end, as asked"],
	])("after_turn for $reader", (facts, words) => {
		expect(WAITING_REASONS.after_turn.words(facts)).toBe(words);
	});

	it.each([
		[person, "Waiting for your answer above"],
		[caller, "Waiting for the person to answer a question"],
	])("person for $reader", (facts, words) => {
		expect(WAITING_REASONS.person.words(facts)).toBe(words);
	});

	it.each([
		[person, "May not have been read: you stopped it"],
		[caller, "May not have been read: the turn was stopped"],
	])("stopped for $reader", (facts, words) => {
		expect(UNSURE_REASONS.stopped(facts)).toBe(words);
	});

	it.each([
		[person, "May not have been read: the organizer stopped it"],
		[caller, "May not have been read: the organizer stopped it"],
	])("stopped by someone else, for $reader", (facts, words) => {
		expect(
			UNSURE_REASONS.stopped({ ...facts, stoppedBy: "the organizer" }),
		).toBe(words);
	});

	it.each([
		[person, "Goes with your next message"],
		[caller, "Goes with the next message"],
	])("kept for $reader", (facts, words) => {
		expect(UNSURE_REASONS.kept(facts)).toBe(words);
	});

	it.each([
		["none", undefined, "Sent, not read yet"],
		["command_run", undefined, "Command run"],
		["read", "14:02", "Read 14:02"],
	] as const)("handed-over line for %s", (kind, at, words) => {
		expect(handedOverLine(kind, { at })).toBe(words);
	});

	it("has no sentence about an agent that went on", () => {
		expect(handedOverLine("went_on" as never, { at: "14:02" })).toBeUndefined();
	});

	it.each([
		["too_late", MESSAGE_CHANGE_REFUSALS.too_late],
	])("%s names the agent the message is on its way to", (_code, words) => {
		expect(words(person)).toBe("Too late, it's on its way to Claude");
	});

	const callerWords = [
		...Object.entries(WAITING_REASONS).map(
			([code, reason]) => [`waiting ${code}`, reason.words] as const,
		),
		...Object.entries(UNSURE_REASONS).map(
			([code, words]) => [`unsure ${code}`, words] as const,
		),
		...Object.entries(NOT_SENT_REASONS).map(
			([code, words]) => [`not sent ${code}`, words] as const,
		),
		...Object.entries(SEND_REFUSALS).map(
			([code, words]) => [`refusal ${code}`, words] as const,
		),
		["change too_late", MESSAGE_CHANGE_REFUSALS.too_late] as const,
	];

	it.each(callerWords)("never tells a caller 'you': %s", (_name, words) => {
		expect(words({ ...caller, ahead: 2, until: "15:00" })).not.toMatch(
			/\byou(r)?\b/i,
		);
	});
});
