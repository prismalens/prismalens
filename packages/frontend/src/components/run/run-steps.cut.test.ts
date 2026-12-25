// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { expect, it } from "vitest";
import { deriveSteps } from "./run-steps";

const preview = `${"x".repeat(4000)}…`;

it.each([
	["an agent's call from before the mark was written", "Bash", preview, true],
	["the workspace's setup, which keeps more", "workspace_setup", preview, undefined],
	["an output one character shorter", "Bash", preview.slice(1), undefined],
])("reads %s as cut: %#", (_case, name, output, cut) => {
	const event: CanonicalEvent = {
		runId: "run-1",
		branchId: "main",
		path: [],
		seq: 1,
		ts: "2026-01-05T10:00:00.000Z",
		kind: "tool_result",
		label: null,
		result: { toolCallId: "c1", name, ok: true, source: name, preview: output },
	};
	expect(deriveSteps([event]).map((s) => s.cut)).toEqual([cut]);
});

it("a step keeps an MCP tool's whole input, however long", () => {
	const args = { path: "a.txt", content: "x".repeat(40_000) };
	const event: CanonicalEvent = {
		runId: "run-1",
		branchId: "main",
		path: [],
		seq: 1,
		ts: "2026-01-05T10:00:00.000Z",
		kind: "agent_step",
		label: null,
		text: "",
		toolCalls: [{ toolCallId: "c1", name: "mcp__files__write", args }],
	};
	expect(deriveSteps([event]).map((s) => s.input)).toEqual([
		JSON.stringify(args, null, 2),
	]);
});
