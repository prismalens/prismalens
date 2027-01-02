// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PROVIDER_RETRY_ATTEMPTS } from "@prismalens/wire/schemas";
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
			books: { reported: { inputTokens: 12 } },
		});
	});

	it("is an error when the agent stopped without an answer", () => {
		expect(afterAnswer(answered({ responded: false }))).toEqual({
			step: "end",
			end: { error: "The agent stopped without an answer" },
			safeToWrite: true,
			books: null,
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
			books: {},
		});
	});

	it("takes no end snapshot when the agent was ended by force", () => {
		const end: TurnEnd = { stop: "cancelled", forced: true };
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end,
			safeToWrite: false,
			books: {},
		});
	});
});

describe("a provider stop that clears by itself in seconds", () => {
	it("is waited out 30 s and the message sent again as try 2", () => {
		expect(afterAnswer(answered({ end: rateLimited }))).toEqual({
			step: "retry",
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
			books: null,
		});
	});

	it("waits a minute when the provider asked for one, and ends the turn when it asked for more", () => {
		const asked = (retryAfterSeconds: number): TurnEnd => ({
			error: "overloaded",
			failure: { mode: "overloaded", retryAfterSeconds },
		});
		expect(afterAnswer(answered({ end: asked(60) }))).toEqual({
			step: "retry",
			attempt: 2,
			waitMs: 60_000,
			stop: "overloaded",
		});
		expect(afterAnswer(answered({ end: asked(61) }))).toEqual({
			step: "end",
			end: {
				error: "overloaded",
				failure: { mode: "overloaded", retryAfterSeconds: 61, attempt: 1 },
			},
			safeToWrite: true,
			books: null,
		});
	});

	it("ends the turn with the stop after the last try", () => {
		const end: TurnEnd = {
			error: "overloaded",
			failure: { mode: "overloaded", retryAfterSeconds: 1 },
		};
		expect(
			afterAnswer(answered({ end, attempt: PROVIDER_RETRY_ATTEMPTS })),
		).toEqual({
			step: "end",
			end: {
				error: "overloaded",
				failure: {
					mode: "overloaded",
					retryAfterSeconds: 1,
					attempt: PROVIDER_RETRY_ATTEMPTS,
				},
			},
			safeToWrite: true,
			books: null,
		});
	});

	it("keeps the provider's own classification over auth-required words on a key", () => {
		const end: TurnEnd = {
			error: "Authentication required",
			failure: { mode: "rate_limited" },
		};
		expect(afterAnswer(answered({ end, keyed: true }))).toEqual({
			step: "retry",
			attempt: 2,
			waitMs: 30_000,
			stop: "rate_limited",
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
			books: null,
		});
	});

	it("is not waited out once a Send now ended the turn: the turn ends as cancelled", () => {
		expect(
			afterAnswer(answered({ end: rateLimited, interrupted: true })),
		).toEqual({
			step: "end",
			end: { stop: "cancelled" },
			safeToWrite: true,
			books: null,
		});
	});

	it("still ends with the stop after a Send now when it would not be retried", () => {
		expect(
			afterAnswer(answered({ end: rateLimited, attempt: 3, interrupted: true })),
		).toEqual({
			step: "end",
			end: {
				error: "429 Too Many Requests",
				failure: { mode: "rate_limited", attempt: 3 },
			},
			safeToWrite: true,
			books: null,
		});
	});

	it.each([
		"rate_limited",
		"overloaded",
	] as const)("is recorded as gone through when the message retried after %s is answered", (retried) => {
		expect(afterAnswer(answered({ attempt: 2, retried }))).toEqual({
			step: "end",
			end: { stop: "end_turn" },
			safeToWrite: true,
			books: {},
			cameThrough: retried,
		});
	});

	it("is not recorded as gone through by a cancelled try", () => {
		const end: TurnEnd = { stop: "cancelled" };
		expect(
			afterAnswer(answered({ end, attempt: 2, retried: "overloaded" })),
		).toEqual({ step: "end", end, safeToWrite: true, books: {} });
	});

	it("sends a command again alone, and a message with its files behind the note", () => {
		expect(retryPrompt([{ type: "text", text: " /compact" }])).toEqual([
			{ type: "text", text: " /compact" },
		]);
		const file = {
			type: "resource_link" as const,
			uri: "file:///notes.md",
			name: "notes.md",
		};
		expect(retryPrompt([{ type: "text", text: "read this" }, file])).toEqual([
			{ type: "text", text: PROVIDER_RETRY_NOTE },
			{ type: "text", text: "read this" },
			file,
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
			books: null,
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
			books: null,
		});
	});

	it("takes no end snapshot when the agent was ended by force", () => {
		const end: TurnEnd = {
			error: "402",
			failure: { mode: "out_of_credit" },
			forced: true,
		};
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end: {
				error: "402",
				failure: { mode: "out_of_credit", attempt: 1 },
				forced: true,
			},
			safeToWrite: false,
			books: null,
		});
	});

	it("leaves an error it can't sort as it is, with no end snapshot", () => {
		const end: TurnEnd = { error: "Authentication required", refused: true };
		expect(afterAnswer(answered({ end }))).toEqual({
			step: "end",
			end,
			safeToWrite: false,
			books: null,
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
			books: { reported: { inputTokens: 3 } },
		});
	});

	it("ends with no end snapshot when the agent was ended by force", () => {
		const forced: TurnEnd = { stop: "cancelled", forced: true };
		expect(
			afterAnswer(answered({ end: forced, refusal: "denied" })),
		).toEqual({ step: "end", end: forced, safeToWrite: false, books: {} });
	});
});

describe("a turn that ends while its sub-agents work", () => {
	it("follows them", () => {
		const end: TurnEnd = { stop: "end_turn", usage: { outputTokens: 9 } };
		expect(afterAnswer(answered({ end, awaitsSubagents: true }))).toEqual({
			step: "follow_subagents",
			spent: { outputTokens: 9 },
		});
	});

	it.each([
		{ name: "the run was stopped", over: { stopped: true } },
		{ name: "a Send now ended the turn", over: { interrupted: true } },
	])("ends instead when $name", ({ over }) => {
		expect(afterAnswer(answered({ awaitsSubagents: true, ...over }))).toEqual({
			step: "end",
			end: { stop: "end_turn" },
			safeToWrite: true,
			books: {},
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
		{ name: "an error", rest: { error: "boom" }, safeToWrite: true },
	])("ends the turn on $name while they work", ({ rest, safeToWrite }) => {
		expect(afterSubagents(rest, null, undefined)).toEqual({
			step: "end",
			end: rest,
			safeToWrite,
			books: null,
		});
	});

	it("ends the turn with the level's failure when one of them broke it", () => {
		expect(
			afterSubagents({ stop: "end_turn" }, "Codex lost its rules", undefined),
		).toEqual({
			step: "end",
			end: { error: "Codex lost its rules" },
			safeToWrite: true,
			books: null,
		});
	});
});

describe("a run whose permission level no longer holds", () => {
	const levelFailed = { message: "Codex ran it without asking", unasked: false };

	it("fails an answered turn with that cause", () => {
		expect(afterAnswer(answered({ levelFailed }))).toEqual({
			step: "end",
			end: { error: "Codex ran it without asking" },
			safeToWrite: true,
			books: null,
		});
	});

	it("keeps the turn's own error unless a call ran unasked", () => {
		const end: TurnEnd = { error: "harness exited early", forced: true };
		expect(afterAnswer(answered({ end, levelFailed }))).toEqual({
			step: "end",
			end,
			safeToWrite: false,
			books: null,
		});
		expect(
			afterAnswer(
				answered({ end, levelFailed: { ...levelFailed, unasked: true } }),
			),
		).toEqual({
			step: "end",
			end: { error: "Codex ran it without asking" },
			safeToWrite: false,
			books: null,
		});
	});
});

describe("the agent's receipt of a prompt", () => {
	it("is any stop but cancelled", () => {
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

	it("names the messages alone when the turn carried no instructions", () => {
		expect(receipts(["m1"], undefined)).toEqual([{ ids: ["m1"] }]);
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
	const none = { beforeSummary: false, duringSummary: false };
	const before = { beforeSummary: true, duringSummary: false };
	const during = { beforeSummary: false, duringSummary: true };

	it("is done with its last turn's stop", () => {
		expect(runEnd({ stop: "max_tokens" }, none)).toEqual({
			end: "done",
			stop: "max_tokens",
		});
	});

	it("fails with its last turn's error", () => {
		expect(runEnd(rateLimited, none)).toEqual({
			end: "failed",
			turn: rateLimited,
		});
	});

	it("is cancelled by a cancelled turn", () => {
		expect(runEnd({ stop: "cancelled" }, none)).toEqual({ end: "cancelled" });
	});

	it.each<{ name: string; last: TurnEnd }>([
		{ name: "an answer", last: { stop: "end_turn" } },
		{ name: "an error", last: rateLimited },
	])("is cancelled by a Stop before the tools' summary, after $name", ({ last }) => {
		expect(runEnd(last, before)).toEqual({ end: "cancelled" });
	});

	it("is cancelled by a Stop during the tools' summary after a failed turn", () => {
		expect(runEnd(rateLimited, during)).toEqual({ end: "cancelled" });
	});

	it("stays done when a Stop lands during the tools' summary after an answer", () => {
		expect(runEnd({ stop: "end_turn" }, during)).toEqual({
			end: "done",
			stop: "end_turn",
		});
	});
});
