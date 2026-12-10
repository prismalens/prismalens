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
				text: "OpenCode needs you to sign in again before it can reopen this thread's session.",
			},
		},
		{
			kind: "timeout" as const,
			agent: "Codex",
			said: "ACP session/load timed out after 120000ms",
			expected: {
				cause: "reopen",
				text: "Codex did not answer within 120s when asked to reopen this thread's session. Resume asks again.",
			},
		},
		{
			kind: "unclassified" as const,
			agent: "Claude Code",
			said: "boom",
			expected: {
				cause: "reopen",
				text: "Claude Code refused to reopen this thread's session: boom. Resume asks again; PrismaLens never starts a new session on its own.",
			},
		},
	])("$kind -> $expected.cause", ({ kind, agent, said, expected }) => {
		expect(reopenRefusalCut(kind, agent, said)).toEqual(expected);
	});

	it.each(["missing", "provider", "exit"] as const)(
		"%s returns null",
		(kind) => {
			expect(reopenRefusalCut(kind, "OpenCode", "some error")).toBeNull();
		},
	);
});
