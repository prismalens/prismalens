// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { PROVIDER_RETRY_NOTE } from "./provider-failure.js";
import {
	type Answered,
	afterAnswer,
	afterSubagents,
	queueTurnEnd,
	receipts,
	received,
	retryPrompt,
	runEnd,
	type TurnEnd,
} from "./turn-steps.js";

const answered = (over: Partial<Answered> = {}): Answered => ({
	end: { stop: "end_turn" },
	attempt: 1,
	command: false,
	responded: true,
	stopped: false,
	interrupted: false,
	levelFailed: null,
	refusal: null,
	awaitsSubagents: false,
	keyed: false,
	...over,
});

const rateLimited: TurnEnd = {
	error: "429 Too Many Requests",
	failure: { mode: "rate_limited" },
};

describe("a turn the agent answered", () => {
	it("ends and records what it spent", () => {
		const end: TurnEnd = { stop: "end_turn", usage: { inputTokens: 12 } };
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end,
			safeToWrite: true,
			books: true,
		});
	});

	it("is an error when the agent stopped without an answer", () => {
		expect(afterAnswer(answered({ responded: false }))).toEqual({
			step: "end",
			end: { error: "The agent stopped without an answer" },
			safeToWrite: true,
			books: false,
		});
	});

	it.each([
		{ name: "a command's own turn", over: { command: true } },
		{ name: "a stopped run", over: { stopped: true } },
	])("ends without an answer for $name", ({ over }) => {
		expect(afterAnswer(answered({ responded: false, ...over }))).toEqual({
			step: "end",
			end: { stop: "end_turn" },
			safeToWrite: true,
			books: true,
		});
	});

	it("takes no end snapshot when the agent was ended by force", () => {
		const end: TurnEnd = { stop: "cancelled", forced: true };
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end,
			safeToWrite: false,
			books: true,
		});
	});
});

describe("a provider stop that clears by itself in seconds", () => {
	it("is waited out 30 s and the message sent again as try 2", () => {
		expect(afterAnswer(answered({ end: rateLimited }))).toEqual({
			step: "retry",
			failure: { mode: "rate_limited", attempt: 1 },
			attempt: 2,
			waitMs: 30_000,
			stop: "rate_limited",
		});
	});

	it("waits as long as the provider asked", () => {
		const end: TurnEnd = {
			error: "overloaded",
			failure: { mode: "overloaded", retryAfterSeconds: 12 },
		};
		expect(afterAnswer(answered({ end, attempt: 2 }))).toEqual({
			step: "retry",
			failure: { mode: "overloaded", retryAfterSeconds: 12, attempt: 2 },
			attempt: 3,
			waitMs: 12_000,
			stop: "overloaded",
		});
	});

	it("ends the turn with the stop once the wait is longer than a minute", () => {
		expect(afterAnswer(answered({ end: rateLimited, attempt: 3 }))).toEqual({
			step: "end",
			end: {
				error: "429 Too Many Requests",
				failure: { mode: "rate_limited", attempt: 3 },
			},
			safeToWrite: true,
			books: false,
		});
	});

	it("ends the turn with the stop after try 5", () => {
		const end: TurnEnd = {
			error: "overloaded",
			failure: { mode: "overloaded", retryAfterSeconds: 1 },
		};
		expect(afterAnswer(answered({ end, attempt: 5 }))).toEqual({
			step: "end",
			end: {
				error: "overloaded",
				failure: { mode: "overloaded", retryAfterSeconds: 1, attempt: 5 },
			},
			safeToWrite: true,
			books: false,
		});
	});

	it("is not sent again once the run was stopped", () => {
		expect(afterAnswer(answered({ end: rateLimited, stopped: true }))).toEqual({
			step: "end",
			end: {
				error: "429 Too Many Requests",
				failure: { mode: "rate_limited", attempt: 1 },
			},
			safeToWrite: true,
			books: false,
		});
	});

	it("is recorded as gone through when the retried message is answered", () => {
		expect(
			afterAnswer(answered({ attempt: 2, retried: "rate_limited" })),
		).toEqual({
			step: "end",
			end: { stop: "end_turn" },
			safeToWrite: true,
			books: true,
			cameThrough: "rate_limited",
		});
	});

	it("is not recorded as gone through by a cancelled try", () => {
		const end: TurnEnd = { stop: "cancelled" };
		expect(
			afterAnswer(answered({ end, attempt: 2, retried: "overloaded" })),
		).toEqual({ step: "end", end, safeToWrite: true, books: true });
	});

	it("sends the message again behind a note, and a command alone", () => {
		expect(retryPrompt([{ type: "text", text: "fix the test" }])).toEqual([
			{ type: "text", text: PROVIDER_RETRY_NOTE },
			{ type: "text", text: "fix the test" },
		]);
		expect(retryPrompt([{ type: "text", text: " /compact" }])).toEqual([
			{ type: "text", text: " /compact" },
		]);
	});
});

describe("a fault only the person can clear", () => {
	it("ends the turn at once when the account is out of credit", () => {
		const end: TurnEnd = {
			error: "402",
			failure: { mode: "out_of_credit" },
		};
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end: { error: "402", failure: { mode: "out_of_credit", attempt: 1 } },
			safeToWrite: true,
			books: false,
		});
	});

	it("reads auth-required as a rejected key when the agent runs on a key", () => {
		const end: TurnEnd = { error: "Authentication required" };
		expect(afterAnswer(answered({ end, keyed: true }))).toEqual({
			step: "end",
			end: {
				error: "Authentication required",
				failure: { mode: "key_rejected", attempt: 1 },
			},
			safeToWrite: true,
			books: false,
		});
	});

	it("leaves an error it can't sort as it is, with no end snapshot", () => {
		const end: TurnEnd = { error: "Authentication required", refused: true };
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end,
			safeToWrite: false,
			books: false,
		});
	});
});

describe("an ask refused in an agent whose refusal ends its turn", () => {
	const end: TurnEnd = { stop: "cancelled", usage: { inputTokens: 3 } };

	it.each([
		["denied", "the person said no"],
		["timed_out", "nobody answered in time"],
		["unattended", "nobody is watching this run"],
	])("goes on in the same turn when it was %s", (refusal, why) => {
		expect(afterAnswer(answered({ end, refusal }))).toEqual({
			step: "go_on",
			text: `[PrismaLens] That action was refused: ${why}. It did not run. Go on without it.`,
			cause: "action_refused",
			spent: { inputTokens: 3 },
		});
	});

	it.each([
		{ name: "the run was stopped", over: { stopped: true } },
		{ name: "a Send now ended the turn", over: { interrupted: true } },
	])("ends the turn when $name", ({ over }) => {
		expect(afterAnswer(answered({ end, refusal: "denied", ...over }))).toEqual({
			step: "end",
			end,
			safeToWrite: true,
			books: true,
		});
	});
});

describe("a turn that ends while its sub-agents work", () => {
	it("follows them before anything else is sent", () => {
		const end: TurnEnd = { stop: "end_turn", usage: { outputTokens: 9 } };
		expect(afterAnswer(answered({ end, awaitsSubagents: true }))).toEqual({
			step: "follow_subagents",
			spent: { outputTokens: 9 },
		});
	});

	it("ends instead when the run was stopped", () => {
		expect(
			afterAnswer(answered({ awaitsSubagents: true, stopped: true })),
		).toEqual({
			step: "end",
			end: { stop: "end_turn" },
			safeToWrite: true,
			books: true,
		});
	});

	it("goes on with their results once they finished", () => {
		expect(
			afterSubagents({ stop: "end_turn" }, null, { outputTokens: 9 }),
		).toEqual({
			step: "go_on",
			text: "[PrismaLens] Your sub-agents have finished. Go on with their results.",
			cause: "subagents_done",
			spent: { outputTokens: 9 },
		});
	});

	it.each<{ name: string; rest: TurnEnd; safeToWrite: boolean }>([
		{ name: "a Stop", rest: { stop: "cancelled" }, safeToWrite: true },
		{
			name: "the agent's exit",
			rest: { error: "harness exited early", forced: true },
			safeToWrite: false,
		},
	])("ends the turn on $name while they work", ({ rest, safeToWrite }) => {
		expect(afterSubagents(rest, null, undefined)).toEqual({
			step: "end",
			end: rest,
			safeToWrite,
			books: false,
		});
	});

	it("ends the turn with the level's failure when one of them broke it", () => {
		expect(
			afterSubagents({ stop: "end_turn" }, "Codex lost its rules", undefined),
		).toEqual({
			step: "end",
			end: { error: "Codex lost its rules" },
			safeToWrite: true,
			books: false,
		});
	});
});

describe("a run whose permission level no longer holds", () => {
	const levelFailed = { message: "Codex ran it without asking", unasked: false };

	it("fails the turn with that cause, whatever the agent then said", () => {
		expect(afterAnswer(answered({ levelFailed }))).toEqual({
			step: "end",
			end: { error: "Codex ran it without asking" },
			safeToWrite: true,
			books: false,
		});
	});

	it("keeps the turn's own error unless a call ran unasked", () => {
		const end: TurnEnd = { error: "harness exited early", forced: true };
		expect(afterAnswer(answered({ end, levelFailed }))).toEqual({
			step: "end",
			end,
			safeToWrite: false,
			books: false,
		});
		expect(
			afterAnswer(
				answered({ end, levelFailed: { ...levelFailed, unasked: true } }),
			),
		).toEqual({
			step: "end",
			end: { error: "Codex ran it without asking" },
			safeToWrite: false,
			books: false,
		});
	});
});

describe("the agent's receipt of a prompt", () => {
	it("is any stop but cancelled", () => {
		expect(received({ stop: "end_turn" })).toBe(true);
		expect(received({ stop: "max_tokens" })).toBe(true);
		expect(received({ stop: "cancelled" })).toBe(false);
		expect(received({ error: "boom" })).toBe(false);
	});

	it("names 50 messages a receipt, the first with the instructions it carried", () => {
		const ids = Array.from({ length: 120 }, (_, i) => `m${i}`);
		expect(receipts(ids, "rev-2")).toEqual([
			{ ids: ids.slice(0, 50), instructions: "rev-2" },
			{ ids: ids.slice(50, 100) },
			{ ids: ids.slice(100) },
		]);
	});

	it("is one receipt for instructions alone, and none for nothing", () => {
		expect(receipts([], "rev-2")).toEqual([{ ids: [], instructions: "rev-2" }]);
		expect(receipts([], undefined)).toEqual([]);
	});
});

describe("what a turn's end means for the queued messages it carried", () => {
	it.each<{ end: TurnEnd; outcome: string }>([
		{ end: { stop: "end_turn" }, outcome: "done" },
		{ end: { stop: "cancelled" }, outcome: "stopped" },
		{ end: { error: "boom" }, outcome: "failed" },
	])("is $outcome", ({ end, outcome }) => {
		expect(queueTurnEnd(end, true)).toEqual({ sent: true, outcome });
	});

	it("keeps the provider stop, and says when the prompt never went out", () => {
		expect(queueTurnEnd(rateLimited, false)).toEqual({
			sent: false,
			outcome: "failed",
			failure: { mode: "rate_limited" },
		});
	});
});

describe("how a run ends", () => {
	it("is done with its last turn's stop", () => {
		expect(runEnd({ stop: "max_tokens" }, false)).toEqual({
			end: "done",
			stop: "max_tokens",
		});
	});

	it("fails with its last turn's error", () => {
		expect(runEnd(rateLimited, false)).toEqual({
			end: "failed",
			turn: rateLimited,
		});
	});

	it.each<{ name: string; last: TurnEnd; stopped: boolean }>([
		{ name: "a cancelled turn", last: { stop: "cancelled" }, stopped: false },
		{ name: "a Stop after an answer", last: { stop: "end_turn" }, stopped: true },
		{ name: "a Stop after an error", last: rateLimited, stopped: true },
	])("is cancelled by $name", ({ last, stopped }) => {
		expect(runEnd(last, stopped)).toEqual({ end: "cancelled" });
	});
});
