// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { authorOf, systemWritten } from "./transcript-fold.js";

describe("a message PrismaLens writes mid-turn", () => {
	const note = (cause: "action_refused" | "subagents_done", text: string) => ({
		kind: "operator_message" as const,
		runId: "00000000-0000-4000-8000-000000000001",
		branchId: "run",
		path: [],
		seq: 1,
		ts: "2026-12-24T10:00:00.000Z",
		text,
		mode: "queue" as const,
		delivered: true,
		origin: { kind: "system" as const },
		via: { harness: "opencode" as const, model: null, accessLevel: "supervised" as const, cause },
	});

	it.each([
		["action_refused" as const, "[PrismaLens] That action was refused: the person said no. It did not run. Go on without it."],
		["subagents_done" as const, "[PrismaLens] Your sub-agents have finished. Go on with their results."],
	])("of cause %s is authored by the system and system-written", (cause, text) => {
		expect(authorOf(note(cause, text))).toBe("system");
		expect(systemWritten(note(cause, text))).toBe(true);
	});
});
