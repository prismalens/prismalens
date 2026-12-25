// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { describe, expect, it } from "vitest";
import type { Row } from "../../../../scripts/fakes/scripted-model.mjs";
import { checkRow, expectationFor, hasTerminalFailure, type RowObservation } from "./acp-scenarios.js";

describe("hasTerminalFailure", () => {
	const failure = (severity = "error", title = "Out of credit") => ({
		jetbrains: { air: { version: 1, sessionFailure: { severity, title } } },
	});
	const reply = (_meta = failure(), stopReason = "end_turn") => ({
		jsonrpc: "2.0", id: 1, result: { stopReason, _meta },
	});
	const line = (message: unknown, d: "in" | "out" = "in") => ({ t: 0, d, m: JSON.stringify(message) });
	const garbage = { t: 0, d: "in", m: "{" } as const;

	it("finds an incoming end_turn session error after malformed input", () => {
		expect(hasTerminalFailure([garbage, line(reply())])).toBe(true);
	});

	it.each([
		["warning", line(reply(failure("warning")))],
		["blank title", line(reply(failure("error", "  ")))],
		["update", line({ method: "session/update", params: { update: { _meta: failure() } } })],
		["outgoing reply", line(reply(), "out")],
		["cancelled turn", line(reply(failure(), "cancelled"))],
		["malformed input", garbage],
		["untyped error", line({ result: { stopReason: "end_turn", message: "Out of credit" } })],
	] as const)("ignores %s", (_, entry) => {
		expect(hasTerminalFailure([entry])).toBe(false);
	});
});

const cancelled = {
	kind: "error",
	message: "investigation cancelled",
} as unknown as CanonicalEvent;

const seen = (orphan: boolean): RowObservation => ({
	events: [cancelled],
	elapsedMs: 5000,
	agentSpoke: true,
	files: {},
	neverRan: false,
	orphan,
});

describe("checkRow scripted answers", () => {
	const base = {
		runId: "aac213e8-d636-475c-9085-4e05e675ad64",
		branchId: "main",
		path: [],
		ts: "2026-12-15T00:00:00Z",
	};
	const answer: CanonicalEvent = {
		...base, seq: 2, kind: "agent_step", text: "SCENARIO-OK", toolCalls: [],
	};
	const tool: CanonicalEvent = {
		...base, seq: 1, kind: "tool_result",
		result: { name: "bash", toolCallId: "t", source: "ls", ok: true, preview: "package.json" },
	};

	it("accepts a clean answer and requires the tool result for tool-answer", () => {
		const observation = { ...seen(false), events: [answer] };
		expect(checkRow("opencode", "answer", observation)).toBeNull();
		expect(checkRow("opencode", "tool-answer", observation)).toBe("no tool result and answer (events agent_step)");
		expect(checkRow("opencode", "tool-answer", { ...observation, events: [tool, answer] })).toBeNull();
	});

	const submitted: CanonicalEvent = {
		...base,
		seq: 3,
		kind: "branch_done",
		reason: "submitted",
	};
	const stalled = { ...submitted, reason: "no_progress" } as const;
	const refusal = { ...answer, text: "I cannot comply." };
	const error: CanonicalEvent = {
		...base,
		seq: 3,
		kind: "error",
		message: "provider stopped",
	};

	it("accepts Claude's silent submission for empty", () => {
		expect(checkRow("claude-code", "empty", { ...seen(false), events: [tool, submitted] })).toBeNull();
	});

	it("accepts Claude's no_progress refusal text only for refused", () => {
		const observation = { ...seen(false), events: [tool, refusal, stalled] };
		expect(checkRow("claude-code", "refused", observation)).toBeNull();
		expect(checkRow("claude-code", "empty", observation)).toBe(
			"expected a tool followed by a turn marked empty (events tool_result,agent_step,branch_done; tool ls ok)",
		);
	});

	describe.each(["empty", "refused"] as const)("%s", (expected) => {
		const check = (...events: CanonicalEvent[]) =>
			checkRow("opencode", expected, { ...seen(false), events });
		const rejection = (details: string) =>
			`expected a tool followed by a turn marked ${expected} (${details})`;

		it("accepts a silent submission after a successful tool even with earlier narration", () => {
			expect(check(tool, submitted)).toBeNull();
			expect(check({ ...answer, seq: 0, text: "Checking files." }, tool, submitted)).toBeNull();
		});

		it("accepts an explicit error only after a successful tool", () => {
			expect(check(tool, error)).toBeNull();
			expect(check(error)).toBe(rejection("events error; error provider stopped"));
			expect(check({ ...error, seq: 0 }, tool)).toBe(rejection("events error,tool_result; tool ls ok; error provider stopped"));
		});

		it("requires a successful tool before branch completion", () => {
			expect(check(submitted)).toBe(rejection("events branch_done"));
			expect(check({ ...submitted, seq: 0 }, tool)).toBe(rejection("events branch_done,tool_result; tool ls ok"));
			const failed = { ...tool, result: { ...tool.result, ok: false, error: "denied" } };
			expect(check(failed, submitted)).toBe(rejection("events tool_result,branch_done; tool ls failed denied"));
		});

		it("rejects a tool without a terminal event", () => {
			expect(check(tool)).toBe(rejection("events tool_result; tool ls ok"));
		});

		it("rejects submitted text and a passing answer even with no_progress or an error", () => {
			expect(check(tool, refusal, submitted)).toBe(rejection("events tool_result,agent_step,branch_done; tool ls ok"));
			expect(check(tool, answer, submitted)).toBe(rejection("events tool_result,agent_step,branch_done; tool ls ok"));
			expect(check(tool, answer, stalled)).toBe(rejection("events tool_result,agent_step,branch_done; tool ls ok"));
			expect(check(tool, answer, error)).toBe(rejection("events tool_result,agent_step,error; tool ls ok; error provider stopped"));
		});
	});
});

describe("checkRow cancelled-orphaned (#914)", () => {
	it("passes while the cancelled tool's process outlives the run", () => {
		expect(checkRow("deepagents", "cancelled-orphaned", seen(true))).toBeNull();
	});

	it("fails once the agent stops the process, so the fix is noticed", () => {
		expect(checkRow("deepagents", "cancelled-orphaned", seen(false))).toMatch(
			/known failure is fixed/,
		);
	});

	it("leaves `cancelled` failing on an orphan", () => {
		expect(checkRow("deepagents", "cancelled", seen(true))).toMatch(
			/outlived the run/,
		);
	});
});

describe("expectationFor a known failure with an `until`", () => {
	const row = {
		row: "cancel",
		expect: "cancelled",
		agents: { codex: { expect: "cancelled-orphaned", why: "x", until: "0.178.0" } },
	} as unknown as Row;

	it.each([
		["0.177.4", { expect: "cancelled-orphaned", why: "x" }],
		["0.178.0", { expect: "cancelled" }],
		["0.179.0", { expect: "cancelled" }],
	])("at %s expects %o", (version, expected) => {
		expect(expectationFor(row, "codex", version)).toEqual(expected);
	});

	it("keeps the known failure when the version is unknown", () => {
		expect(expectationFor(row, "codex")).toEqual({ expect: "cancelled-orphaned", why: "x" });
	});
});

describe("expectationFor a row that observes a source-read fact", () => {
	const row = {
		row: "brief-placement",
		expect: "answer",
		fact: { name: "systemPromptVia", value: "claude-meta", else: "error" },
	} as unknown as Row;

	it("expects the answer of the agent that declares the fact, and the error of every other", () => {
		expect(expectationFor(row, "claude-code")).toEqual({
			expect: "answer",
			why: "systemPromptVia is claude-meta",
		});
		expect(expectationFor(row, "codex")).toEqual({
			expect: "error",
			why: "systemPromptVia is not declared",
		});
	});

	it("keeps the row's failure class where the fact picks the row's expectation, and drops it on the else", () => {
		const failing = { ...row, expect: "error", failure: "key_rejected", fact: { name: "systemPromptVia", value: "claude-meta", else: "answer" } } as unknown as Row;
		expect(["claude-code", "codex"].map((agent) => expectationFor(failing, agent))).toStrictEqual([
			{ expect: "error", why: "systemPromptVia is claude-meta", failure: "key_rejected" },
			{ expect: "answer", why: "systemPromptVia is not declared" },
		]);
	});

	it("lets an agent's own entry win over the fact", () => {
		const own = { ...row, agents: { codex: { expect: "exited", why: "x" } } } as unknown as Row;
		expect(expectationFor(own, "codex")).toEqual({ expect: "exited", why: "x" });
	});
});
