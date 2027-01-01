// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, CanonicalEventSchema, HARNESS_DATA_NOTE } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { deriveTranscript } from "./thread-events";
import {
	gatewayNode,
	matchGateway,
	outcomeLine,
	statusWord,
	stepNode,
	turnFolds,
	workedLabel,
} from "./spine";

const base = (seq: number) => ({
	runId: "00000000-0000-4000-8000-000000000001",
	branchId: "main",
	path: [],
	seq,
	ts: `2026-11-03T10:00:${String(seq).padStart(2, "0")}Z`,
	label: null,
});

describe("stepNode (#1020): an ordinary call by what it names", () => {
	it("reads commands, telemetry queries, files, edits and searches", () => {
		expect(stepNode({ name: "Bash", args: { command: "git status" } })).toBe("command");
		expect(
			stepNode({
				name: "Bash",
				args: { command: "curl -sG 'http://prom:9090/api/v1/query' --data-urlencode 'query=up'" },
			}),
		).toBe("telemetry");
		expect(stepNode({ name: "Read", args: { path: "a.ts" }, category: "file" })).toBe("read");
		expect(stepNode({ name: "Edit", args: { path: "a.ts" }, category: "file" })).toBe("edit");
		expect(stepNode({ name: "Write", args: { file_path: "a.ts" } })).toBe("edit");
		expect(stepNode({ name: "grep", args: { pattern: "x" }, category: "search" })).toBe("search");
	});

	it("names a user's MCP tool telemetry only when it says so, and falls back to an honest tool", () => {
		expect(stepNode({ name: "mcp__observability__query_metrics", args: {} })).toBe("telemetry");
		expect(stepNode({ name: "mcp__tickets__create_issue", args: {} })).toBe("tool");
		expect(stepNode({ name: "something", args: {} })).toBe("tool");
	});

	it("draws a PrismaLens tool by its own name", () => {
		expect(stepNode({ name: "mcp__pl__run_status", args: {}, gateway: "pl_run_status" })).toBe(
			"knowledge",
		);
		expect(gatewayNode("pl_artifact_publish")).toBe("artifact");
		expect(gatewayNode("pl_usage_read")).toBe("knowledge");
	});
});

describe("outcomeLine (#1020)", () => {
	it("is the first line as plain text, capped, or Failed for an empty error", () => {
		expect(outcomeLine({ output: "\n  Running on the first turn\nmore" })).toBe("Running on the first turn");
		expect(outcomeLine({ output: "a\u0007b" })).toBe("a b");
		expect(outcomeLine({ output: "x".repeat(200) })?.length).toBe(120);
		expect(outcomeLine({ output: "", isError: true })).toBe("Failed");
		expect(outcomeLine({})).toBeNull();
	});

	it("skips the data note every result leads with, and shows no raw JSON", () => {
		const lines = (...l: string[]) => l.join(String.fromCharCode(10));
		expect(outcomeLine({ output: lines(HARNESS_DATA_NOTE, "No thread") })).toBe("No thread");
		expect(outcomeLine({ output: lines(HARNESS_DATA_NOTE, "{", '  "title": "x"', "}") })).toBeNull();
		expect(outcomeLine({ output: lines(HARNESS_DATA_NOTE, "[]"), isError: true })).toBe("Failed");
		expect(outcomeLine({ output: HARNESS_DATA_NOTE })).toBeNull();
	});
});

describe("matchGateway (#1020)", () => {
	const step = (seq: number, id: string, name: string): CanonicalEvent => ({
		kind: "agent_step",
		...base(seq),
		text: "",
		toolCalls: [{ toolCallId: id, name, args: {} }],
	});
	const call = (seq: number, name: string, output: string): CanonicalEvent => ({
		kind: "harness_tool_call",
		...base(seq),
		server: "prismalens-1",
		name,
		at: base(seq).ts,
		turn: "first",
		output,
	});

	it("pairs each recorded call with the agent's own call of it, in order; the rest stand alone", () => {
		const out = matchGateway([
			step(0, "c1", "mcp__prismalens-1__run_status"),
			call(1, "pl_run_status", "running"),
			step(2, "c2", "mcp__prismalens-1__run_status"),
			call(3, "pl_run_status", "completed"),
			call(4, "pl_usage_read", "3 entries"),
			step(5, "c3", "mcp__other__run_status"),
		]);
		expect(out.byCall.get("c1")?.output).toBe("running");
		expect(out.byCall.get("c2")?.output).toBe("completed");
		expect(out.byCall.has("c3")).toBe(false);
		expect(Array.from(out.unmatched)).toEqual(["main-4"]);
	});

	it("pairs a deferred call through pl_tools_call with the target it recorded", () => {
		const viaCall = (seq: number, name: string, output: string): CanonicalEvent => ({
			...(call(seq, name, output) as Extract<CanonicalEvent, { kind: "harness_tool_call" }>),
			via: "tools_call",
		});
		const deferred = (seq: number, id: string, target: string): CanonicalEvent => ({
			kind: "agent_step",
			...base(seq),
			text: "",
			toolCalls: [{ toolCallId: id, name: "mcp__prismalens-1__tools_call", args: { name: target, arguments: {} } }],
		});
		const out = matchGateway([
			deferred(0, "d1", "pl_thread_list"),
			viaCall(1, "pl_thread_list", "2 threads"),
			deferred(2, "d2", "pl_attachments_list"),
			viaCall(3, "pl_cron_list", "1 schedule"),
		]);
		expect(out.byCall.get("d1")?.name).toBe("pl_thread_list");
		expect(out.byCall.has("d2")).toBe(false);
		expect(Array.from(out.unmatched)).toEqual(["main-3"]);
	});

	it("pairs a wrapper call that never resolved, recorded as pl_tools_call with no via", () => {
		const out = matchGateway([
			{
				kind: "agent_step",
				...base(0),
				text: "",
				toolCalls: [
					{ toolCallId: "d1", name: "mcp__prismalens-1__tools_call", args: { name: "nope", arguments: {} } },
				],
			},
			call(1, "pl_tools_call", "Unknown tool"),
		]);
		expect(out.byCall.get("d1")?.output).toBe("Unknown tool");
		expect(Array.from(out.unmatched)).toEqual([]);
	});

	it("pairs a refused pl_tools_call wrapper by its recorded input, not a later call of the same target", () => {
		type Recorded = Extract<CanonicalEvent, { kind: "harness_tool_call" }>;
		const refused: CanonicalEvent = {
			...(call(1, "pl_tools_call", "invalid arguments") as Recorded),
			input: { name: "pl_thread_list", arguments: "x" },
			isError: true,
		};
		const later: CanonicalEvent = {
			...(call(3, "pl_thread_list", "2 threads") as Recorded),
			via: "tools_call",
		};
		const deferred = (seq: number, id: string): CanonicalEvent => ({
			kind: "agent_step",
			...base(seq),
			text: "",
			toolCalls: [
				{
					toolCallId: id,
					name: "mcp__prismalens-1__tools_call",
					args: { name: "pl_thread_list" },
				},
			],
		});
		const out = matchGateway([deferred(0, "d1"), refused, deferred(2, "d2"), later]);
		expect(out.byCall.get("d1")?.output).toBe("invalid arguments");
		expect(out.byCall.get("d2")?.output).toBe("2 threads");
		expect(out.unmatched.size).toBe(0);
	});
});

describe("turnFolds (#1020)", () => {
	const op = (key: string, at: string) => ({ kind: "operator", key, at, state: "started" });
	it("folds a finished turn's work behind one row, leaving the answer, artifacts and errors out", () => {
		const items = [
			op("o1", "2026-11-03T10:00:00Z"),
			{ kind: "prose", key: "p1", text: "Looking", at: "2026-11-03T10:00:05Z" },
			{ kind: "tools", key: "t1", at: "2026-11-03T10:00:06Z", until: "2026-11-03T10:01:00Z" },
			{ kind: "gateway", key: "g1", at: "2026-11-03T10:01:10Z" },
			{ kind: "artifact", key: "a1" },
			{ kind: "prose", key: "p2", text: "The answer", at: "2026-11-03T10:02:00Z" },
			{ kind: "end", key: "e1" },
		];
		const [fold] = turnFolds(items, false);
		expect(fold).toEqual({ key: "fold-o1", at: 1, hidden: [1, 2, 3], seconds: 120, start: 0, end: 7 });
		expect(turnFolds(items, true)).toEqual([]);
	});

	it("folds an earlier turn while the run is live, and never a turn with no work", () => {
		const items = [
			op("o1", "2026-11-03T10:00:00Z"),
			{ kind: "tools", key: "t1", at: "2026-11-03T10:00:06Z" },
			{ kind: "prose", key: "p1", text: "Done", at: "2026-11-03T10:00:30Z" },
			{ kind: "operator", key: "o2", at: "2026-11-03T10:01:00Z", state: "delivered" },
			{ kind: "prose", key: "p2", text: "Hi", at: "2026-11-03T10:01:05Z" },
			{ kind: "operator", key: "q", at: "2026-11-03T10:01:06Z", state: "queued" },
		];
		const folds = turnFolds(items, true);
		expect(folds.map((f) => f.key)).toEqual(["fold-o1"]);
		expect(turnFolds(items, false).map((f) => f.key)).toEqual(["fold-o1"]);
	});

	it("keeps one turn around a message the agent took while it worked", () => {
		const items = [
			op("o1", "2026-11-03T10:00:00Z"),
			{ kind: "tools", key: "t1", at: "2026-11-03T10:00:06Z" },
			{ ...op("mid", "2026-11-03T10:00:10Z"), midTurn: true },
			{ kind: "tools", key: "t2", at: "2026-11-03T10:00:20Z" },
			{ kind: "prose", key: "p1", text: "Done", at: "2026-11-03T10:00:30Z" },
		];
		expect(turnFolds(items, false).map((f) => [f.key, f.hidden, f.end])).toEqual([["fold-o1", [1, 3], 5]]);
	});

	it("says no time when the turn kept none", () => {
		const [fold] = turnFolds([{ kind: "operator", key: "o", state: "started" }, { kind: "tools", key: "t" }], false);
		expect(fold?.seconds).toBeNull();
		expect(workedLabel(null)).toBeNull();
		expect(workedLabel(252)).toBe("Worked for 4m 12s");
	});

	it("keeps an earlier turn's time when a later message reopens the session and is stopped", () => {
		const at = (s: number) => new Date(Date.UTC(2026, 10, 3, 10, 0, s)).toISOString();
		const said = (text: string, s: number) => ({ kind: "operator_message", text, mode: "queue", delivered: true, ts: at(s) });
		const opening = (s: number) => [
			{ kind: "session_config", option: "model", value: "test/model", accepted: true, ts: at(s) },
			{ kind: "session_opened", harness: "opencode", how: "load", carrier: "event", cause: "follow_up", model: "test/model", ts: at(s) },
		];
		const work = (id: string, s: number) => [
			{ kind: "agent_step", text: "", toolCalls: [{ toolCallId: id, name: "bash", args: {} }], ts: at(s) },
			{ kind: "tool_result", result: { name: "bash", toolCallId: id, ok: true, source: "bash", preview: "ok" }, ts: at(s + 2) },
		];
		const events = [
			...opening(0),
			said("first", 0),
			...work("a", 10),
			{ kind: "agent_step", text: "Done.", toolCalls: [], ts: at(42) },
			{ kind: "branch_done", reason: "submitted", ts: at(42) },
			...opening(77),
			said("second", 77),
			...work("b", 80),
			{ kind: "error", message: "thread cancelled", ts: at(85) },
		].map((step, n) =>
			CanonicalEventSchema.parse({
				runId: "11111111-1111-4111-8111-111111111111",
				branchId: "main",
				path: [],
				seq: n,
				...step,
			}),
		);
		const items = deriveTranscript(events, {
			run: { status: "cancelled", live: false, error: null, endReason: null, completedAt: at(85), lastTurnOutcome: "stopped" },
		});
		expect(turnFolds(items, false).map((f) => f.seconds)).toEqual([42, 8]);
	});

	it("drops a duration under a second", () => {
		expect(workedLabel(0)).toBeNull();
		expect(workedLabel(0.4)).toBeNull();
		expect(workedLabel(1)).toBe("Worked for 1s");
	});
});

describe("statusWord (#1020)", () => {
	it("keeps the agent's word, capitalised", () => {
		expect(statusWord("supported")).toBe("Supported");
		expect(statusWord("refuted")).toBe("Refuted");
	});
});
