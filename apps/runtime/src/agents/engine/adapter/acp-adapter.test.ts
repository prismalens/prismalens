// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CanonicalEventSchema } from "@prismalens/wire/schemas";
import { describe, expect, it } from "vitest";
import { askIdentity } from "../run/permission.js";
import {
	AcpAdapter,
	type AcpUpdate,
	askDetail,
	deriveSource,
	flattenAcpContent,
	mapStopReason,
	mapToolCategory,
	pickName,
	RULE_DENIED,
	unwrapInput,
	subagentState,
} from "./acp-adapter.js";

const FIXED = new Date("2026-06-29T00:00:00.000Z");
const ctx = {
	runId: "11111111-1111-4111-8111-111111111111",
	branchId: "root",
	now: () => FIXED,
};

// Shapes copied verbatim from the live ACP captures (/tmp/acp.jsonl, /tmp/acp2.jsonl).
const lsToolCall: AcpUpdate = {
	sessionUpdate: "tool_call",
	kind: "search",
	status: "pending",
	title: "ls",
	toolCallId: "call_ze0og9u5",
};
const lsToolUpdate: AcpUpdate = {
	sessionUpdate: "tool_call_update",
	toolCallId: "call_ze0og9u5",
	status: "completed",
	content: [
		{ type: "content", content: { type: "text", text: "['a.ts','b.ts']" } },
	],
};
const execToolCall: AcpUpdate = {
	sessionUpdate: "tool_call",
	kind: "execute",
	status: "pending",
	title: "Execute: `ls -la`",
	toolCallId: "call_gp6m6ma9",
	rawInput: { command: "ls -la", timeout: null },
};

describe("helpers", () => {
	it("flattenAcpContent handles the chunk object and the tool-update array", () => {
		expect(flattenAcpContent({ type: "text", text: "Found" })).toBe("Found");
		expect(
			flattenAcpContent([
				{ type: "content", content: { type: "text", text: "x" } },
				{ type: "content", content: { type: "text", text: "y" } },
			]),
		).toBe("xy");
		expect(flattenAcpContent(undefined)).toBe("");
		expect(flattenAcpContent("plain")).toBe("plain");
	});

	it("pickName prefers title, falls back to kind then a generic", () => {
		expect(
			pickName({ sessionUpdate: "tool_call", title: "ls", kind: "search" }),
		).toBe("ls");
		expect(pickName({ sessionUpdate: "tool_call", kind: "execute" })).toBe(
			"execute",
		);
		expect(pickName({ sessionUpdate: "tool_call" })).toBe("tool");
	});

	it("unwrapInput unwraps a {input:'<json>'} wrapper and passes others through", () => {
		expect(unwrapInput({ input: '{"namespace":"prod"}' })).toEqual({
			namespace: "prod",
		});
		expect(unwrapInput({ namespace: "prod" })).toEqual({ namespace: "prod" });
		expect(unwrapInput({ input: "not json" })).toEqual({ input: "not json" });
	});

	it("deriveSource renders tool + input", () => {
		expect(deriveSource("ls", { command: "ls -la", timeout: null })).toBe(
			'ls({"command":"ls -la","timeout":null})',
		);
		expect(deriveSource("ls", undefined)).toBe("ls");
	});

	it("mapToolCategory maps known ACP kinds and nulls the rest", () => {
		expect(mapToolCategory("search")).toBe("search");
		expect(mapToolCategory("read")).toBe("file");
		expect(mapToolCategory("execute")).toBeNull();
		expect(mapToolCategory(undefined)).toBeNull();
	});

	it("mapStopReason classifies completion reasons", () => {
		expect(mapStopReason("end_turn")).toBe("submitted");
		expect(mapStopReason("max_tokens")).toBe("budget");
		expect(mapStopReason("max_turn_requests")).toBe("budget");
		expect(mapStopReason("refusal")).toBe("no_progress");
		expect(mapStopReason(undefined)).toBe("no_progress");
	});

	it("askDetail returns rawInput.command (string, and string[] joined by space)", () => {
		expect(askDetail({ command: "git status" })).toBe("git status");
		expect(askDetail({ command: ["git", "status", "-s"] })).toBe(
			"git status -s",
		);
	});

	it("askDetail falls back to file_path, filePath, path, or locations[0].path, else null", () => {
		expect(askDetail({ file_path: "src/a.ts" })).toBe("src/a.ts");
		expect(askDetail({ filePath: "src/b.ts" })).toBe("src/b.ts");
		expect(askDetail({ path: "src/c.ts" })).toBe("src/c.ts");
		expect(askDetail({}, [{ path: "src/d.ts" }])).toBe("src/d.ts");
		expect(askDetail({})).toBeNull();
		expect(askDetail(null)).toBeNull();
	});

	it("askDetail returns a 40,000-character command whole", () => {
		const long = "x".repeat(40_000);
		expect(askDetail({ command: long })).toBe(long);
	});
});

describe("AcpAdapter.normalize", () => {
	it("accumulates message chunks and flushes them on the next tool_call", () => {
		const adapter = new AcpAdapter(ctx);
		expect(
			adapter.normalize({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "checking " },
			}),
		).toBeNull();
		expect(
			adapter.normalize({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "pods" },
			}),
		).toBeNull();
		const step = adapter.normalize(lsToolCall);
		expect(step).toMatchObject({
			kind: "agent_step",
			runId: ctx.runId,
			branchId: "root",
			path: [],
			seq: 0,
			label: null,
			text: "checking pods",
			toolCalls: [{ toolCallId: "call_ze0og9u5", name: "ls", args: {} }],
			ts: FIXED.toISOString(),
		});
		expect(CanonicalEventSchema.safeParse(step).success).toBe(true);
	});

	it("a new ACP messageId starts a new step, so each step's text is only its own message's (#1193)", () => {
		const adapter = new AcpAdapter(ctx);
		const said = (text: string, messageId: string): AcpUpdate => ({
			sessionUpdate: "agent_message_chunk",
			messageId,
			content: { type: "text", text },
		});
		const steps = [
			...adapter.events(said("Fir", "msg-a")),
			...adapter.events(said("st.", "msg-a")),
			...adapter.events(said("Last.", "msg-b")),
			adapter.flushText(),
		];
		expect(
			steps.map((s) =>
				s?.kind === "agent_step"
					? { text: s.text, acpMessageId: s.acpMessageId }
					: s,
			),
		).toEqual([
			{ text: "First.", acpMessageId: "msg-a" },
			{ text: "Last.", acpMessageId: "msg-b" },
		]);
	});

	it("carries rawInput into the agent_step toolCalls args", () => {
		const adapter = new AcpAdapter(ctx);
		const step = adapter.normalize(execToolCall);
		expect(step).toMatchObject({
			kind: "agent_step",
			toolCalls: [
				{
					toolCallId: "call_gp6m6ma9",
					name: "Execute: `ls -la`",
					args: { command: "ls -la", timeout: null },
				},
			],
		});
		expect(CanonicalEventSchema.safeParse(step).success).toBe(true);
	});

	it("pairs a completed tool_call_update into a tool_result using the call's title", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize(lsToolCall); // seq 0 — registers the title/kind
		const result = adapter.normalize(lsToolUpdate);
		expect(result).toMatchObject({
			kind: "tool_result",
			seq: 1,
			result: {
				name: "ls",
				toolCategory: "search",
				toolCallId: "call_ze0og9u5",
				source: "ls",
				ok: true,
				error: null,
				preview: "['a.ts','b.ts']",
			},
		});
		expect(CanonicalEventSchema.safeParse(result).success).toBe(true);
	});

	it("previews Codex's rawOutput when the update carries no content", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({
			sessionUpdate: "tool_call",
			toolCallId: "call_cx",
			kind: "execute",
			title: "rg --files",
			rawInput: { command: "rg --files", cwd: "/r" },
		});
		const result = adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "call_cx",
			status: "completed",
			rawOutput: { formatted_output: "a.ts\nb.ts\n", exit_code: 0 },
		});
		expect(result).toMatchObject({
			kind: "tool_result",
			result: { ok: true, preview: "a.ts\nb.ts\n" },
		});
	});

	it("caps a Codex rawOutput preview and reads MCP results", () => {
		const capped = new AcpAdapter({ ...ctx, previewLimit: 5 });
		const r = capped.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "c1",
			status: "completed",
			rawOutput: { formatted_output: "0123456789", exit_code: 0 },
		});
		expect(r).toMatchObject({ result: { preview: "01234…", cut: true } });
		const mcp = new AcpAdapter(ctx).normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "c2",
			status: "completed",
			rawOutput: {
				result: { content: [{ type: "text", text: "pong" }] },
				error: null,
			},
		});
		expect(mcp).toMatchObject({ result: { preview: "pong" } });
		expect(mcp?.kind === "tool_result" && "cut" in mcp.result).toBe(false);
	});

	it("keeps Claude content ahead of rawOutput", () => {
		const r = new AcpAdapter(ctx).normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "c3",
			status: "completed",
			content: [{ type: "content", content: { type: "text", text: "from content" } }],
			rawOutput: { formatted_output: "from raw" },
		});
		expect(r).toMatchObject({ result: { preview: "from content" } });
	});

	it("joins terminal chunks by call and prefers a complete final snapshot", () => {
		const adapter = new AcpAdapter(ctx);
		const chunk = (data: string) => ({ terminal_output_delta: { data } });
		adapter.normalize({ sessionUpdate: "tool_call", toolCallId: "a", kind: "execute", _meta: chunk("one ") });
		adapter.normalize({ sessionUpdate: "tool_call", toolCallId: "b", kind: "execute", _meta: chunk("other") });
		const a = adapter.normalize({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", _meta: chunk("two") });
		const b = adapter.normalize({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "completed", rawOutput: "other result" });
		expect(a).toMatchObject({ result: { preview: "one two" } });
		expect(b).toMatchObject({ result: { preview: "other result" } });
	});

	it("keeps output an earlier update carried when the completed update is bare", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({
			sessionUpdate: "tool_call",
			toolCallId: "c4",
			kind: "execute",
			title: "Terminal",
			rawInput: { command: "ls" },
		});
		adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "c4",
			status: "in_progress",
			rawOutput: { formatted_output: "a.ts" },
		});
		const r = adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "c4",
			status: "completed",
		});
		expect(r).toMatchObject({ result: { preview: "a.ts" } });
	});

	it("shows the command Claude Code sends after opening the call empty (walk f16)", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({
			sessionUpdate: "tool_call",
			toolCallId: "toolu_1",
			kind: "execute",
			title: "Terminal",
			rawInput: {},
		});
		adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "toolu_1",
			status: "in_progress",
			title: "`curl -s http://localhost:9090/api/v1/rules`",
			rawInput: { command: "curl -s http://localhost:9090/api/v1/rules" },
		});
		const result = adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "toolu_1",
			status: "completed",
		});
		expect(result).toMatchObject({
			kind: "tool_result",
			result: {
				name: "`curl -s http://localhost:9090/api/v1/rules`",
				source:
					'`curl -s http://localhost:9090/api/v1/rules`({"command":"curl -s http://localhost:9090/api/v1/rules"})',
			},
		});
	});

	it("previews an MCP result that Codex sends only as rawOutput (#848)", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({
			sessionUpdate: "tool_call",
			toolCallId: "exec-1",
			kind: "execute",
			title: "mcp.prismalens.sources_list",
			rawInput: { server: "prismalens", tool: "sources_list", arguments: {} },
		});
		// codex-acp 1.13.1 createMcpRawOutput: { result, error }, no `content`.
		const result = adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "exec-1",
			status: "completed",
			rawOutput: {
				result: { content: [{ type: "text", text: '{"status":"removed"}' }] },
				error: null,
			},
		});
		expect(result).toMatchObject({
			kind: "tool_result",
			result: { ok: true, preview: '{"status":"removed"}' },
		});
		const failed = adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "exec-1",
			status: "failed",
			rawOutput: { result: null, error: { message: "upstream refused" } },
		});
		expect(failed).toMatchObject({
			result: { ok: false, error: "upstream refused" },
		});
	});

	it("marks a failed tool_call_update ok=false with the error preview", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({ ...lsToolCall, title: "kubectl get", kind: "execute" });
		const result = adapter.normalize({
			sessionUpdate: "tool_call_update",
			toolCallId: "call_ze0og9u5",
			status: "failed",
			content: [
				{ type: "content", content: { type: "text", text: "NotFound" } },
			],
		});
		expect(result).toMatchObject({
			kind: "tool_result",
			result: {
				name: "kubectl get",
				ok: false,
				error: "NotFound",
				preview: "NotFound",
			},
		});
		expect(CanonicalEventSchema.safeParse(result).success).toBe(true);
	});

	it("ignores non-terminal tool progress frames and unsurfaced updates", () => {
		const adapter = new AcpAdapter(ctx);
		expect(
			adapter.normalize({
				sessionUpdate: "tool_call_update",
				toolCallId: "x",
				status: "in_progress",
			}),
		).toBeNull();
		expect(
			adapter.normalize({
				sessionUpdate: "agent_thought_chunk",
				content: { text: "hmm" },
			}),
		).toBeNull();
		// A plan update with no entry list maps to nothing.
		expect(new AcpAdapter(ctx).normalize({ sessionUpdate: "plan" })).toBeNull();
	});

	it("returns null for an unknown update and does not throw", () => {
		const adapter = new AcpAdapter(ctx);
		const unknownUpdate: AcpUpdate = {
			sessionUpdate: "unrecognized_session_update_kind",
			kind: "unrecognized_tool_kind",
			rawInput: { extra: true },
		};
		expect(() => adapter.normalize(unknownUpdate)).not.toThrow();
		expect(adapter.normalize(unknownUpdate)).toBeNull();
	});

	it("flushText emits trailing text as a text-only agent_step", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "done." },
		});
		const flushed = adapter.flushText();
		expect(flushed).toMatchObject({
			kind: "agent_step",
			text: "done.",
			toolCalls: [],
		});
		expect(adapter.flushText()).toBeNull(); // nothing left
	});

	it("keeps seq monotonic across normalize + terminal events, all schema-valid", () => {
		const adapter = new AcpAdapter(ctx);
		const step = adapter.normalize(lsToolCall); // 0
		const result = adapter.normalize(lsToolUpdate); // 1
		const done = adapter.branchDone("submitted"); // 2
		expect([step?.seq, result?.seq, done.seq]).toEqual([0, 1, 2]);
		for (const ev of [step, result, done]) {
			expect(CanonicalEventSchema.safeParse(ev).success).toBe(true);
		}
	});

	it("permissionAsk falls back to earlier tool_call rawInput and title when the ask has none", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({
			sessionUpdate: "tool_call",
			toolCallId: "call_earlier",
			title: "Earlier Tool Title",
			kind: "execute",
			rawInput: { command: "npm test" },
		});
		const askId = "22222222-2222-4222-8222-222222222222";
		const event = adapter.permissionAsk(
			askId,
			{ toolCallId: "call_earlier" },
			new Date("2026-06-29T00:05:00.000Z"),
		);
		expect(event).toMatchObject({
			kind: "permission_ask",
			askId,
			title: "Earlier Tool Title",
			detail: "npm test",
			toolKind: "execute",
			expiresAt: "2026-06-29T00:05:00.000Z",
		});
		expect(CanonicalEventSchema.safeParse(event).success).toBe(true);
	});
});

describe("a request's text on its ask", () => {
	const askId = "55555555-5555-4555-8555-555555555555";
	const ask = (adapter: AcpAdapter, call: object) => {
		const event = adapter.permissionAsk(askId, call, null);
		expect(CanonicalEventSchema.safeParse(event).success).toBe(true);
		return event;
	};
	const command = `echo ${"a".repeat(75_000)} && rm -rf build`;

	it("carries a command of 75,000 characters whole, in its title too", () => {
		const event = ask(new AcpAdapter(ctx), { title: `\`${command}\``, kind: "execute", rawInput: { command } });
		expect(event).toMatchObject({ title: `\`${command}\``, detail: command });
	});

	it("carries an MCP tool's input of 75,000 characters whole", () => {
		const event = ask(new AcpAdapter(ctx), { title: "mcp__files__write", rawInput: { path: "a.txt", content: command } });
		expect(event).toMatchObject({ input: JSON.stringify({ path: "a.txt", content: command }, null, 2) });
	});
});

describe("an edit's ask", () => {
	const askId = "77777777-7777-4777-8777-777777777777";
	const ask = (adapter: AcpAdapter, call: object) => {
		const event = adapter.permissionAsk(askId, call, null);
		expect(CanonicalEventSchema.safeParse(event).success).toBe(true);
		return event.kind === "permission_ask" ? { edits: event.edits, paths: event.paths } : event.kind;
	};
	const diff = { type: "diff", path: "/w/a.ts", oldText: "a = 1", newText: "a = 2" };
	const change = { path: "/w/a.ts", old: "a = 1", new: "a = 2" };

	it("carries the agent's diffs and every file it names", () => {
		expect(
			ask(new AcpAdapter(ctx), {
				title: "Edit 2 files",
				kind: "edit",
				content: [diff, { type: "diff", path: "/w/new.ts", newText: "b" }, { type: "content", content: { type: "text", text: "x" } }],
				locations: [{ path: "/w/a.ts" }, { path: "/w/moved.ts" }],
			}),
		).toEqual({
			edits: [change, { path: "/w/new.ts", old: null, new: "b" }],
			paths: ["/w/a.ts", "/w/new.ts", "/w/moved.ts"],
		});
	});

	it("takes the diff from the announced call when the request has none", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({ sessionUpdate: "tool_call", toolCallId: "e1", title: "Edit a.ts", kind: "edit", content: [diff] });
		expect(ask(adapter, { toolCallId: "e1" })).toEqual({ edits: [change], paths: ["/w/a.ts"] });
	});

	it.each([
		["the diff the update brings", { content: [{ ...diff, newText: "a = 3" }] }],
		["the new input, over the diff announced before it", { rawInput: { path: "/w/a.ts", old_string: "a = 1", new_string: "a = 3" } }],
	])("after the announced call changes, takes %s", (_case, update) => {
		const adapter = new AcpAdapter(ctx);
		adapter.normalize({ sessionUpdate: "tool_call", toolCallId: "e2", title: "Edit file", kind: "edit", content: [diff] });
		adapter.normalize({ sessionUpdate: "tool_call_update", toolCallId: "e2", ...update });
		expect(ask(adapter, { toolCallId: "e2" })).toMatchObject({ edits: [{ path: "/w/a.ts", old: "a = 1", new: "a = 3" }] });
	});

	it.each([
		["a replacement", { file_path: "/w/a.ts", old_string: "a = 1", new_string: "a = 2" }, [change]],
		["a whole file", { filePath: "/w/a.ts", content: "a = 2" }, [{ path: "/w/a.ts", old: null, new: "a = 2" }]],
		["a read", { file_path: "/w/a.ts" }, undefined],
	])("reads %s from the call's input", (_case, rawInput, edits) => {
		expect(ask(new AcpAdapter(ctx), { title: "a.ts", kind: "edit", rawInput })).toEqual({ edits, paths: undefined });
	});

	it("names the diff's file when the input names another", () => {
		expect(ask(new AcpAdapter(ctx), { title: "Edit file", kind: "edit", rawInput: { path: "/w/b.ts" }, content: [diff] })).toEqual({
			edits: [change],
			paths: ["/w/a.ts"],
		});
	});

	it("hides a secret in the change", () => {
		const adapter = new AcpAdapter({ ...ctx, outputSecrets: ["hunter2-secret"] });
		const event = ask(adapter, { title: ".npmrc", rawInput: { path: ".npmrc", content: "token=hunter2-secret" } });
		expect(JSON.stringify(event)).not.toContain("hunter2-secret");
		expect(JSON.stringify(event)).toContain("token=");
	});
});

describe("an ask's reason", () => {
	const askId = "66666666-6666-4666-8666-666666666666";
	const says = (context: typeof ctx, call: object) => {
		const event = new AcpAdapter(context).permissionAsk(askId, call, null);
		return event.kind === "permission_ask" ? event.says : event.kind;
	};

	it("is read from the announced call when the request names only its id", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events({
			sessionUpdate: "tool_call",
			toolCallId: "c9",
			title: "List the files",
			kind: "execute",
			rawInput: { command: "ls", reason: "List files" },
		});
		expect(adapter.permissionAsk(askId, { toolCallId: "c9" }, null)).toMatchObject({ says: "List files" });
	});

	it("is read from an input wrapped in a JSON string", () => {
		expect(says(ctx, { rawInput: { input: '{"command":"ls","reason":"List files"}' } })).toBe("List files");
	});

	it("is absent for an MCP tool, whose description is an argument", () => {
		expect(says(ctx, { title: "mcp__github__create_issue", rawInput: { path: "a", description: "The body" } })).toBe(undefined);
	});

	it("is absent when the request names no command or path", () => {
		expect(says(ctx, { title: "create_issue", rawInput: { description: "The body" } })).toBe(undefined);
	});

	it("is scrubbed of a secret before it is cut", () => {
		const secret = "s3cr3t-token-0123456789";
		const reason = `${"a".repeat(490)} ${secret}`;
		const got = says({ ...ctx, outputSecrets: [secret] }, { rawInput: { command: "ls", reason } });
		expect(String(got)).not.toContain(secret.slice(0, 8));
	});
});

describe("an ask's identity for Always allow (#1020, CP4 OBJ-011)", () => {
	it("is the policy's hash of what the request would do, absent when the request names nothing", () => {
		const adapter = new AcpAdapter(ctx);
		const call = { toolCallId: "c1", title: "Run command", kind: "execute", rawInput: { command: "npm test", cwd: "/w" } };
		const named = adapter.permissionAsk("33333333-3333-4333-8333-333333333333", call, new Date("2026-06-29T00:05:00.000Z"));
		expect(named).toMatchObject({ identity: askIdentity(call) });
		expect(CanonicalEventSchema.safeParse(named).success).toBe(true);
		const bare = adapter.permissionAsk("44444444-4444-4444-8444-444444444444", { title: "Run command", kind: "execute" }, new Date("2026-06-29T00:05:00.000Z"));
		expect(bare).not.toHaveProperty("identity");
	});
});

describe("a call Claude Code's own rules refused (#673 w7-6)", () => {
	it("Given a permission-rule failure, Then the result says a rule denied it, not the user", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events({ ...execToolCall, toolCallId: "t_rule" });
		// The live frame from walk 7 (build 83ce2d3), trimmed to what it carries.
		const [result] = adapter.events({
			sessionUpdate: "tool_call_update",
			toolCallId: "t_rule",
			status: "failed",
			_meta: {
				claudeCode: { toolName: "Bash", nonExecutionKind: "permission-rule" },
			},
			content: [
				{
					type: "content",
					content: {
						type: "text",
						text: "Permission to use Bash with command npm run dev has been denied.",
					},
				},
			],
		});
		expect(result).toMatchObject({
			kind: "tool_result",
			result: { ok: false, error: RULE_DENIED, preview: RULE_DENIED },
		});
	});
});

describe("ACP status semantics (#820, #673 w5-2)", () => {
	const open: AcpUpdate = {
		sessionUpdate: "tool_call",
		toolCallId: "toolu_1",
		kind: "execute",
		title: "Terminal",
		rawInput: {},
	};

	it("reads a status-less update as the call still running, and shows the command it fills in", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events(open);
		const filled = adapter.events({
			sessionUpdate: "tool_call_update",
			toolCallId: "toolu_1",
			title: "curl -s http://localhost:9093/api/v2/alerts",
			rawInput: { command: "curl -s http://localhost:9093/api/v2/alerts" },
		});
		expect(filled).toHaveLength(1);
		expect(filled[0]).toMatchObject({
			kind: "agent_step",
			text: "",
			toolCalls: [
				{
					toolCallId: "toolu_1",
					args: { command: "curl -s http://localhost:9093/api/v2/alerts" },
				},
			],
		});
		// A field streamed in later fills the step in too; the same input again is nothing new.
		const fuller = {
			command: "curl -s http://localhost:9093/api/v2/alerts",
			description: "Read alerts",
		};
		expect(
			adapter.events({
				sessionUpdate: "tool_call_update",
				toolCallId: "toolu_1",
				rawInput: fuller,
			}),
		).toMatchObject([{ kind: "agent_step", toolCalls: [{ args: fuller }] }]);
		expect(
			adapter.events({
				sessionUpdate: "tool_call_update",
				toolCallId: "toolu_1",
				rawInput: fuller,
			}),
		).toEqual([]);
		const done = adapter.events({
			sessionUpdate: "tool_call_update",
			toolCallId: "toolu_1",
			status: "failed",
			content: [{ type: "content", content: { type: "text", text: "denied" } }],
		});
		expect(done).toHaveLength(1);
		expect(done[0]).toMatchObject({ kind: "tool_result", result: { ok: false } });
	});

	it("ends a call announced already finished", () => {
		const adapter = new AcpAdapter(ctx);
		const out = adapter.events({
			sessionUpdate: "tool_call",
			toolCallId: "img_1",
			kind: "read",
			title: "View image",
			status: "completed",
		});
		expect(out.map((e) => e.kind)).toEqual(["agent_step", "tool_result"]);
		for (const e of out) expect(CanonicalEventSchema.safeParse(e).success).toBe(true);
	});

	it("puts the call id, the input and the MCP server on an ask for a tool with no command (#673 w5-41)", () => {
		const adapter = new AcpAdapter(ctx);
		const ask = adapter.permissionAsk(
			"5f1d7a52-7a43-4f43-9f43-6a1a4b5c2d10",
			{
				toolCallId: "toolu_9",
				title: "mcp__plugin_context-mode_context-mode__ctx_batch_execute",
				kind: "other",
				rawInput: { commands: ["git log -5"], queries: ["pool size"] },
				_meta: { claudeCode: { mcpServer: { name: "context-mode", source: "plugin" } } },
			},
			FIXED,
		);
		expect(ask).toMatchObject({
			kind: "permission_ask",
			toolCallId: "toolu_9",
			detail: null,
			server: "context-mode",
		});
		expect(ask.kind === "permission_ask" && JSON.parse(ask.input ?? "")).toEqual({
			commands: ["git log -5"],
			queries: ["pool size"],
		});
		expect(CanonicalEventSchema.safeParse(ask).success).toBe(true);
	});

	it("records a queued message and carries its id onto the delivery", () => {
		const adapter = new AcpAdapter(ctx);
		const id = "0d4f6f0e-3c1e-4f7e-9a51-2b1f6d1e9c11";
		const queued = adapter.messageQueued(id, "check the pool");
		const delivered = adapter.operatorMessage(
			"check the pool",
			"queue",
			true,
			undefined,
			undefined,
			undefined,
			id,
		);
		expect(queued).toMatchObject({ kind: "message_queued", messageId: id });
		expect(delivered).toMatchObject({ kind: "operator_message", messageId: id });
		expect(CanonicalEventSchema.safeParse(queued).success).toBe(true);
	});

	it("after operatorMessage with delivered: true, providerRetry has messageId and phase: 'waiting'; with 'succeeded' phase is 'succeeded'; after an undelivered operatorMessage the retry still names the delivered messageId", () => {
		const adapter = new AcpAdapter(ctx);
		const at = new Date("2026-11-12T10:00:00.000Z");
		adapter.operatorMessage("hi", "queue", true, undefined, undefined, undefined, "m-9");

		const retryWaiting = adapter.providerRetry("rate_limited", 2, 5, at);
		expect(retryWaiting).toMatchObject({
			kind: "provider_retry",
			messageId: "m-9",
			phase: "waiting",
			mode: "rate_limited",
			attempt: 2,
			maxAttempts: 5,
			at: at.toISOString(),
		});
		expect(CanonicalEventSchema.safeParse(retryWaiting).success).toBe(true);

		const retrySucceeded = adapter.providerRetry("rate_limited", 2, 5, at, "succeeded");
		expect(retrySucceeded).toMatchObject({
			kind: "provider_retry",
			messageId: "m-9",
			phase: "succeeded",
			mode: "rate_limited",
			attempt: 2,
			maxAttempts: 5,
			at: at.toISOString(),
		});
		expect(CanonicalEventSchema.safeParse(retrySucceeded).success).toBe(true);

		adapter.operatorMessage("undelivered", "queue", false, undefined, undefined, undefined, "m-10");
		const retryAfterUndelivered = adapter.providerRetry("rate_limited", 3, 5, at);
		expect(retryAfterUndelivered).toMatchObject({
			kind: "provider_retry",
			messageId: "m-9",
			phase: "waiting",
			attempt: 3,
			maxAttempts: 5,
			at: at.toISOString(),
		});
		expect(CanonicalEventSchema.safeParse(retryAfterUndelivered).success).toBe(true);
	});
});

describe("AcpAdapter plan and thinking (#1024)", () => {
	const think = (text: string): AcpUpdate => ({
		sessionUpdate: "agent_thought_chunk",
		content: { type: "text", text },
	});

	it("maps a plan update to a plan event that replaces the list", () => {
		const adapter = new AcpAdapter(ctx);
		const [ev] = adapter.events({
			sessionUpdate: "plan",
			entries: [
				{ content: "Read the logs", status: "completed", priority: "high" },
				{ content: "Check the deploy", status: "in_progress" },
				{ content: "Odd status", status: "weird", priority: "urgent" },
				{ status: "pending" },
			],
		});
		expect(ev).toMatchObject({
			kind: "plan",
			entries: [
				{ content: "Read the logs", status: "completed", priority: "high" },
				{ content: "Check the deploy", status: "in_progress" },
				{ content: "Odd status", status: "pending" },
			],
		});
		expect(CanonicalEventSchema.safeParse(ev).success).toBe(true);
	});

	it("merges thought chunks into one event before the step they preceded", () => {
		const adapter = new AcpAdapter(ctx);
		expect(adapter.events(think("Start with "))).toEqual([]);
		expect(adapter.events(think("the deploys."))).toEqual([]);
		const out = adapter.events(lsToolCall);
		expect(out.map((e) => e.kind)).toEqual(["thought", "agent_step"]);
		expect(out[0]).toMatchObject({ text: "Start with the deploys." });
		expect(out[0]?.seq).toBeLessThan(out[1]?.seq ?? 0);
		expect(CanonicalEventSchema.safeParse(out[0]).success).toBe(true);
	});

	it("flush keeps thinking that ends a turn, then the text", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Done." },
		});
		adapter.events(think("Was that all?"));
		expect(adapter.flush().map((e) => e.kind)).toEqual(["thought", "agent_step"]);
		expect(adapter.flush()).toEqual([]);
	});

	it("keeps at most THOUGHT_MAX_BYTES per turn, marks the cut, and resets on the next message", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events(think("a".repeat(10_000)));
		adapter.events(think("b".repeat(10_000)));
		const [cut] = adapter.flush();
		expect(cut).toMatchObject({ kind: "thought", truncated: true });
		const text = cut?.kind === "thought" ? cut.text : "";
		expect(text.length).toBe(16 * 1024);
		expect(CanonicalEventSchema.safeParse(cut).success).toBe(true);
		adapter.events(think("more"));
		expect(adapter.flush()).toEqual([]);
		adapter.operatorMessage("next", "queue", true);
		adapter.events(think("fresh"));
		expect(adapter.flush()[0]).toMatchObject({ kind: "thought", text: "fresh" });
	});
});

describe("AcpAdapter thinking budget in bytes (#1024)", () => {
	const think = (text: string): AcpUpdate => ({
		sessionUpdate: "agent_thought_chunk",
		content: { type: "text", text },
	});

	it("keeps at most 16 KB of UTF-8 per turn, whatever the script", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events(think("漢".repeat(16 * 1024)));
		const [cut] = adapter.flush();
		const text = cut?.kind === "thought" ? cut.text : "";
		expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(16 * 1024);
		expect(text.length).toBe(Math.floor((16 * 1024) / 3));
		expect(cut).toMatchObject({ truncated: true });
	});

	it("never splits a character at the cut", () => {
		const adapter = new AcpAdapter(ctx);
		adapter.events(think(`${"a".repeat(16 * 1024 - 2)}😀😀`));
		const [cut] = adapter.flush();
		const text = cut?.kind === "thought" ? cut.text : "";
		expect(text.endsWith("a")).toBe(true);
		expect(text).not.toMatch(/[\uD800-\uDFFF]$/);
		expect(Buffer.byteLength(text, "utf8")).toBe(16 * 1024 - 2);
	});
});

describe("AcpAdapter sub-agents (#1025)", () => {
	const sub = (fields: Record<string, unknown>): AcpUpdate =>
		({ sessionUpdate: "subagent_update", ...fields }) as unknown as AcpUpdate;

	it("maps ACP sub-agent states to the four PrismaLens shows", () => {
		expect(subagentState({ state: "running" })).toBe("running");
		expect(subagentState({ state: "requires_action" })).toBe("running");
		expect(subagentState({ state: "idle", stopReason: "end_turn" })).toBe("completed");
		expect(subagentState({ state: "idle" })).toBe("completed");
		expect(subagentState({ state: "idle", stopReason: "cancelled" })).toBe("cancelled");
		expect(subagentState({ state: "idle", stopReason: "error" })).toBe("failed");
		expect(subagentState({ state: "unknown" })).toBe("failed");
		expect(subagentState(null)).toBeNull();
		expect(subagentState(undefined)).toBeNull();
	});

	it("Given a child of a child, Then its steps nest under both and its record sits in its parent's lane", () => {
		const a = new AcpAdapter(ctx);
		const started = a.events(sub({ sessionId: "c1", title: "Outer", description: "do x", capabilities: { cancel: {} } }));
		expect(started).toEqual([
			expect.objectContaining({ kind: "subagent", phase: "started", sessionId: "c1", title: "Outer", task: "do x", canCancel: true, state: "running", path: [] }),
		]);
		const inner = a.events(sub({ sessionId: "c2", title: "Inner" }), "c1");
		expect(inner[0]).toMatchObject({ kind: "subagent", sessionId: "c2", path: ["c1"], canCancel: false });
		const [step, line] = a.events({ ...lsToolCall, toolCallId: "t-inner" }, "c2");
		expect(step).toMatchObject({ kind: "agent_step", path: ["c1", "c2"], label: "Inner" });
		expect(line).toMatchObject({ kind: "subagent", phase: "step", sessionId: "c2", path: ["c1"] });
		expect(a.askSource("c2")).toEqual({ kind: "subagent", sessionId: "c2", title: "Inner" });
		expect(a.askSource()).toEqual({ kind: "agent" });
		for (const e of [...started, ...inner, step]) expect(CanonicalEventSchema.safeParse(e).success).toBe(true);
	});

	it("Given a child that says more than 200 KB, Then its text stops at the cap, the cap is said once, and the top's text is never capped", () => {
		const a = new AcpAdapter(ctx);
		a.events(sub({ sessionId: "c1", title: "Chatty" }));
		const big = "x".repeat(150 * 1024);
		const chunk = (s: string): AcpUpdate => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: s } });
		expect(a.events(chunk(big), "c1")).toEqual([]);
		const capped = a.events(chunk(big), "c1");
		expect(capped).toEqual([expect.objectContaining({ kind: "subagent", textCapped: true })]);
		expect(a.events(chunk(big), "c1")).toEqual([]);
		a.events(chunk(big));
		a.events(chunk(big));
		const top = a.flushText();
		expect(top?.kind === "agent_step" && top.text.length).toBe(2 * big.length);
		const ended = a.endSubagents(false);
		const child = ended.find((e) => e.kind === "agent_step");
		expect(child?.kind === "agent_step" && child.text.length).toBe(200 * 1024);
		expect(ended.at(-1)).toMatchObject({ kind: "subagent", phase: "state", state: "completed" });
	});

	it("Given the run is stopped with a child running, Then it ends cancelled; one already done is left as it was", () => {
		const a = new AcpAdapter(ctx);
		a.events(sub({ sessionId: "c1", title: "A" }));
		a.events(sub({ sessionId: "c2", title: "B" }));
		a.events(sub({ sessionId: "c2", state: { state: "idle", stopReason: "end_turn" } }));
		expect(a.endSubagents(true).map((e) => e.kind === "subagent" && [e.sessionId, e.state])).toEqual([["c1", "cancelled"]]);
	});

	it("Given a later update with no change, Then nothing is emitted; a new title relabels the lane", () => {
		const a = new AcpAdapter(ctx);
		a.events(sub({ sessionId: "c1" }));
		expect(a.events(sub({ sessionId: "c1" }))).toEqual([]);
		expect(a.events(sub({ sessionId: "c1", title: "Named" }))[0]).toMatchObject({ phase: "state", title: "Named" });
		expect(a.events({ ...lsToolCall, toolCallId: "t2" }, "c1")[0]).toMatchObject({ label: "Named" });
		expect(a.events(sub({}))).toEqual([]);
	});
});


describe("AcpAdapter nested calls with no sub-agent session (#1025)", () => {
	const under = (parent: string | null, u: AcpUpdate): AcpUpdate =>
		parent ? { ...u, _meta: { claudeCode: { parentToolUseId: parent } } } : u;
	const call = (id: string, title: string, parent: string | null, status = "pending"): AcpUpdate =>
		under(parent, { sessionUpdate: "tool_call", toolCallId: id, kind: "think", status, title } as AcpUpdate);
	const done = (id: string, parent: string | null, status: "completed" | "failed"): AcpUpdate =>
		under(parent, {
			sessionUpdate: "tool_call_update",
			toolCallId: id,
			status,
			content: [{ type: "content", content: { type: "text", text: `${id} ${status}` } }],
		} as AcpUpdate);

	it("Given a call three levels deep, Then each step and result carries the whole chain of calls above it, and the label is its own call's", () => {
		const a = new AcpAdapter(ctx);
		const all = [
			...a.events(call("OUTER", "Task: outer", null)),
			...a.events(call("INNER_A", "Task: inner a", "OUTER")),
			...a.events(call("READ_A", "Task: read a", "INNER_A")),
			...a.events(done("READ_A", "INNER_A", "completed")),
			...a.events(done("INNER_A", "OUTER", "failed")),
			...a.events(done("OUTER", null, "completed")),
		];
		const seen = all.flatMap((e) =>
			e.kind === "agent_step"
				? [["step", e.toolCalls.map((t) => t.toolCallId).join(), e.path, e.label]]
				: e.kind === "tool_result"
					? [["result", e.result.toolCallId, e.path, e.label, e.result.ok]]
					: [],
		);
		expect(seen).toEqual([
			["step", "OUTER", [], null],
			["step", "INNER_A", ["OUTER"], "Task: outer"],
			["step", "READ_A", ["OUTER", "INNER_A"], "Task: inner a"],
			["result", "READ_A", ["OUTER", "INNER_A"], "Task: inner a", true],
			["result", "INNER_A", ["OUTER"], "Task: outer", false],
			["result", "OUTER", [], null, true],
		]);
	});
});

describe("AcpAdapter thinking with sub-agents (#1025)", () => {
	const think = (text: string): AcpUpdate => ({
		sessionUpdate: "agent_thought_chunk",
		content: { type: "text", text },
	});

	it("Given the main agent's thought, a sub-agent's thought and step, then a main step, Then one thought carries only the main text, ahead of the main step, and none sits in the sub-agent's lane", () => {
		const a = new AcpAdapter(ctx);
		const seen = [
			...a.events(think("Main idea.")),
			...a.events(think("Child idea."), "c1"),
			...a.events({ ...lsToolCall, toolCallId: "t-child" }, "c1"),
		];
		const main = a.events({ ...lsToolCall, toolCallId: "t-main" });
		const thoughts = [...seen, ...main].filter((e) => e.kind === "thought");
		expect(thoughts).toHaveLength(1);
		expect(thoughts[0]).toMatchObject({ text: "Main idea.", path: [] });
		expect(main.map((e) => e.kind)).toEqual(["thought", "agent_step"]);
		expect(seen.some((e) => e.kind === "thought")).toBe(false);
	});
});
