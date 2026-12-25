// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { failureSentence, failureStatusLine } from "./failure-sentence";

describe("failureStatusLine", () => {
	it("says an auth-required failure plainly, raw text kept as detail (#831 v5-39)", () => {
		expect(failureStatusLine("Codex", "Authentication required")).toBe(
			"Codex is not signed in to its model provider. Sign in with its own CLI, then retry.",
		);
		expect(
			failureSentence("Codex", "Internal error: auth_required"),
		).toMatchObject({
			said: "Codex is not signed in to its model provider.",
			detail: "Internal error: auth_required",
		});
	});

	it("keeps a heading's non-English message, and says no reason only for a bare heading or braces", () => {
		expect(failureStatusLine("Codex", "Error: 权限不足")).toBe(
			'Codex answered "Error: 权限不足".',
		);
		const none = {
			said: "The agent's session ended without giving a reason. Retry runs it again from here.",
			words: null,
		};
		expect(failureSentence("Codex", "Error:")).toEqual(none);
		expect(failureSentence("Codex", "{}\n}")).toEqual(none);
	});

	it("skips a line of box-drawing characters for the words under it", () => {
		expect(failureStatusLine("Codex", "───\ndisk full")).toBe(
			'Codex answered "disk full".',
		);
	});

	it("keeps an agent's own words as they are", () => {
		expect(failureStatusLine("Codex", "disk full")).toBe(
			'Codex answered "disk full".',
		);
	});
});

describe("failureSentence", () => {
	it("quotes the agent's words verbatim, without the engine's wrapper", () => {
		expect(
			failureSentence(
				"Claude Code",
				"harness exited early (code=1 signal=null): permission denied on /tmp/x",
			),
		).toMatchObject({
			said: 'Claude Code answered "permission denied on /tmp/x".',
			words: "permission denied on /tmp/x",
		});
	});

	it("says a signed-out agent plainly and names it (#673 w5-39)", () => {
		expect(
			failureSentence(
				"Claude Code",
				"harness exited early (code=1 signal=null): Not logged in. Run claude /login",
			),
		).toEqual({
			said: "Claude Code is not signed in to its model provider.",
			words: null,
			next: "Sign in with its own CLI, then retry.",
			detail: "Not logged in. Run claude /login",
			// Each failure names who raised it (stop sources, #1101 cat 23).
			source: "agent",
		});
		expect(
			failureSentence(
				"Claude Code",
				"Internal error: Failed to authenticate: OAuth session expired and could not be refreshed",
			),
		).toMatchObject({
			said: "Claude Code's sign-in has expired.",
			words: null,
			next: "Sign in to Claude Code again, then start a new run.",
		});
	});

	// $adab5e11c: a failure with no recorded error says what is known and what to do.
	it("says what is known and offers Retry when nothing was recorded", () => {
		expect(failureSentence("OpenCode", null)).toEqual({
			said: "The agent's session ended without giving a reason. Retry runs it again from here.",
			words: null,
		});
	});

	it("keeps the first line and cuts a long one", () => {
		const { words } = failureSentence("OpenCode", `${"x".repeat(300)}\nstack`);
		expect(words?.length).toBe(200);
	});

	it("formats validation retry failure as PrismaLens finding without agent attribution (#673 w34)", () => {
		const rawError =
			"report did not validate after one retry (no-json-block: no fenced ```json block ...)";
		expect(failureSentence("Claude Code", rawError)).toEqual({
			said: "The agent's report could not be read.",
			words: null,
			next: "Try again, or pick another model.",
			detail: rawError,
			source: "prismalens",
		});
	});

	it("formats produced no evidence failure as PrismaLens finding (#673 w34)", () => {
		const rawError = "investigation produced no evidence: no tool ran";
		const result = failureSentence("OpenCode", rawError);
		expect(result.said).toMatch(/^The agent finished without running/);
		expect(result.words).toBeNull();
		expect(result.next).toBe("Try again, or pick another model.");
		expect(result.detail).toBe(rawError);
	});

	it("takes the agent's detail from the first line that says something, not a lone brace", () => {
		const error = [
			"harness exited early (code=1 signal=null): {",
			'  "message": "not signed in to its provider"',
			"}",
		].join("\n");
		expect(failureSentence("OpenCode", error)).toMatchObject({
			said: "OpenCode is not signed in to its model provider.",
			detail: '"message": "not signed in to its provider"',
		});
	});

	it("gives no detail, and no quoted blank, for an error with no words in it", () => {
		const blank = failureSentence("OpenCode", "{\n}\n");
		expect(blank.detail).toBeUndefined();
		expect(blank.said).toBe(failureSentence("OpenCode", null).said);
	});
});

describe("failureSentence on PrismaLens's own notice", () => {
	it("says the notice as it is, with no words of the agent's", () => {
		const notice =
			"Not resumed: PrismaLens stopped again within 2 minutes of resuming runs, so it resumed none this time.";
		expect(failureSentence("OpenCode", notice)).toEqual({
			said: notice,
			words: null,
		});
	});

	it("still quotes another agent error as the agent's answer", () => {
		expect(failureSentence("OpenCode", "disk full")).toEqual({
			said: 'OpenCode answered "disk full".',
			words: "disk full",
		});
	});

	it("keeps the sign-in sentence for a run not resumed for a sign-in", () => {
		const notice =
			"Not resumed: Codex isn't signed in on studio-mac. Sign in there, then resume.";
		expect(failureSentence("OpenCode", notice)).toEqual({
			said: "OpenCode is not signed in to its model provider.",
			words: null,
			next: "Sign in with its own CLI, then retry.",
			detail: notice,
			source: "agent",
		});
	});
});
