// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { reopenRefusalCut } from "./dispatch.service.js";

describe("reopenRefusalCut (#1334 L3-04)", () => {
	it.each([
		{
			kind: "auth" as const,
			agent: "OpenCode",
			said: "Authentication required",
			expected: {
				cause: "sign_in",
				text: "OpenCode needs you to sign in again before it can reopen this thread's conversation.",
			},
		},
		{
			kind: "timeout" as const,
			agent: "Codex",
			said: "ACP session/load timed out after 120000ms",
			expected: {
				cause: "reopen",
				text: "Codex did not answer within 120s when asked to reopen this thread's conversation. Resume tries again.",
			},
		},
		{
			kind: "unclassified" as const,
			agent: "Claude Code",
			said: "boom",
			expected: {
				cause: "reopen",
				text: `Claude Code could not reopen this thread's conversation ("boom"). Resume tries again.`,
			},
		},
	])("$kind -> $expected.cause", ({ kind, agent, said, expected }) => {
		expect(reopenRefusalCut(kind, agent, said)).toEqual(expected);
	});

	it.each([
		["Internal error.", "Internal error"],
		["boom!?. ", "boom"],
		["it said no... really.", "it said no... really"],
	])("unclassified trims trailing . ! ? and spaces from %j (#1334)", (said, trimmed) => {
		expect(reopenRefusalCut("unclassified", "Codex", said)).toEqual({
			cause: "reopen",
			text: `Codex could not reopen this thread's conversation ("${trimmed}"). Resume tries again.`,
		});
	});

	it("limits unclassified refusal text to 200 characters", () => {
		expect(reopenRefusalCut("unclassified", "X", "a".repeat(300))).toEqual({
			cause: "reopen",
			text: `X could not reopen this thread's conversation ("${"a".repeat(200)}"). Resume tries again.`,
		});
	});

	it.each(["missing", "provider", "exit"] as const)(
		"%s returns null",
		(kind) => {
			expect(reopenRefusalCut(kind, "OpenCode", "some error")).toBeNull();
		},
	);
});
