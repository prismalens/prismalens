// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { failureWords, signInNext, threadFailureLine } from "./failure-words";
import { messageEndLine } from "./run-end-line";

describe("failureWords", () => {
	it("names the agent's own sign-in command when its settings give one", () => {
		expect(
			failureWords("unauthorized", "Codex", "`codex login`, or `OPENAI_API_KEY` in env").next,
		).toBe("Run codex login in a terminal, then retry.");
		expect(failureWords("unauthorized", "Codex").next).toBe(
			"Sign in with its own CLI, then retry.",
		);
	});

	it("names a provider overload and says the setup is fine", () => {
		expect(
			failureWords(
				"provider error 529: overloaded_error — upstream model is temporarily overloaded",
			),
		).toEqual({
			what: "The model provider was busy.",
			next: "Nothing is wrong with your setup. Try again in a minute, or pick another model.",
			plain: true,
			// A provider stop names its registry cause, which says who raised it (#1101 cat 23).
			cause: "overloaded",
		});
	});

	it("names a rejected API key and never says signed in", () => {
		const words = failureWords("Invalid API key", "Codex");
		expect(words.what).toBe("Codex's API key was rejected.");
		expect(words.next).toBe("Update the key in the agent's settings, then try again.");
		expect(words.what).not.toContain("signed in");
	});

	it("names out of credit for 402", () => {
		const words = failureWords("API Error: 402 billing_error", "Codex");
		expect(words.what).toBe("Codex is out of credit on its API account.");
		expect(words.next).toBe("Add credit on the provider's billing page, then try again.");
	});

	it("names spend cap for spend limit", () => {
		const words = failureWords("organization spend limit reached");
		expect(words.what).toBe("Your organization's spend cap was reached.");
		expect(words.next).toBe(
			"Raise the cap on the provider's limits page, or switch to another agent.",
		);
	});

	it("names a sign-in problem", () => {
		expect(failureWords("Run failed: not logged in").what).toBe(
			"The agent is not signed in to its model provider.",
		);
	});

	it("falls back to the error's first clause", () => {
		expect(failureWords("disk full; could not write")).toEqual({
			what: "disk full.",
		});
	});

	// $adab5e11c: a failure with no recorded error says what is known and what to do.
	it("says what is known and offers Retry when nothing was recorded", () => {
		expect(failureWords(null)).toEqual({
			what: "The agent's session ended without giving a reason.",
			next: "Retry runs it again from here.",
		});
	});

	it("words a run that hit its wall clock as a time limit", () => {
		expect(failureWords("harness exceeded its wall clock (1800 s)")).toEqual({
			what: "The run hit its time limit.",
			next: "Continue it, or start a new run with a smaller brief.",
			ours: true,
		});
	});

	it("words a refused model switch as model not taken (#1171)", () => {
		const words = failureWords(
			"OpenCode would not switch to opencode/x; it offered a, b",
			"OpenCode",
		);
		expect(words.what).toBe("OpenCode does not take the model opencode/x.");
		expect(words.next).toBe("Pick another model.");
	});
});

describe("signInNext", () => {
	it("prefers the staged sign-in command over the settings hint", () => {
		expect(
			signInNext(
				{
					signIn: { command: "opencode auth login" },
					loginHint: "`codex login`",
				},
				"Check",
			),
		).toBe("Run opencode auth login in a terminal, then Check.");
	});

	it("reads the command from the hint and skips an env key", () => {
		expect(
			signInNext({ loginHint: "`codex login`, or `OPENAI_API_KEY` in env" }),
		).toBe("Run codex login in a terminal, then retry.");
		expect(
			signInNext({ loginHint: "`ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in env" }, "Check"),
		).toBe("Sign in with its own CLI, then Check.");
	});
});

/** The engine's errors that name a setting, a check or a command, and the words each is shown as. */
const HELD_LEVEL = [
	{
		name: "a setting that lets tools run",
		error: String.raw`OpenCode: your own OpenCode settings let tools run without asking ("*" in C:\Users\a\.config\opencode\opencode.json), so Ask always can't hold. Change that rule, or run this thread at Full access.`,
		what: "Your own OpenCode settings let tools run without asking, so Ask always can't hold.",
		next: String.raw`Change "*" in C:\Users\a\.config\opencode\opencode.json, or run this thread at Full access.`,
	},
	{
		name: "a setting in a file under a folder named oauth",
		error: String.raw`OpenCode: your own OpenCode settings let tools run without asking ("*" in C:\Users\a\oauth\opencode.json), so Ask always can't hold. Change that rule, or run this thread at Full access.`,
		what: "Your own OpenCode settings let tools run without asking, so Ask always can't hold.",
		next: String.raw`Change "*" in C:\Users\a\oauth\opencode.json, or run this thread at Full access.`,
	},
	...["no answer in 10 s", "the request timed out"].map((detail) => ({
		name: `a start check that failed: ${detail}`,
		error: `OpenCode: PrismaLens couldn't confirm that OpenCode asks before it acts, so nothing was started (${detail}). Try again.`,
		what: "PrismaLens couldn't confirm that OpenCode asks before it acts, so nothing was started.",
		next: "Try again.",
	})),
	...["npm publish", "curl https://api.test/402", 'echo "rate limit"'].map(
		(command) => ({
			name: `an unasked command: ${command}`,
			error: `OpenCode ran "${command}" without asking, though this thread is at Ask always. PrismaLens stopped the run; the work so far is kept. Continue to go on.`,
			what: `OpenCode ran "${command}" without asking, though this thread is at Ask always.`,
			next: "PrismaLens stopped the run; the work so far is kept. Continue to go on.",
		}),
	),
];

describe("a permission level PrismaLens could not hold", () => {
	it.each(HELD_LEVEL)("says $name whole, as PrismaLens's own words", ({ error, what, next }) => {
		expect(failureWords(error, "OpenCode")).toMatchObject({ what, next, ours: true });
	});

	it.each(HELD_LEVEL)("gives the thread row $name without its full stop", ({ error, what }) => {
		expect(
			threadFailureLine({ error, harness: "opencode" } as ThreadRow),
		).toBe(what.slice(0, -1));
	});

	it.each(HELD_LEVEL)("ends the message line with $name and its next step", ({ error, what, next }) => {
		expect(messageEndLine(error, null, undefined, "OpenCode")).toBe(`${what} ${next}`);
	});
});
