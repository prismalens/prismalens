// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	PermissionAskOutcome,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { unfence } from "@/components/investigation/Transcript";
import {
	deriveTranscript,
	fileVerb,
	runStepText,
	summarizeTools,
	unmatchedPending,
	type TranscriptItem,
} from "./investigation-events";

const RUN_ID = "00000000-0000-0000-0000-000000000001";
const T0 = Date.parse("2026-09-30T14:27:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

let seq = 0;
const base = (s: number) => ({
	runId: RUN_ID,
	branchId: "run",
	path: [],
	seq: seq++,
	label: null,
	ts: at(s),
});

function step(
	s: number,
	text: string,
	calls: { id: string; name: string; args?: Record<string, unknown> }[] = [],
): CanonicalEvent {
	return {
		kind: "agent_step",
		...base(s),
		text,
		toolCalls: calls.map((c) => ({
			toolCallId: c.id,
			name: c.name,
			args: c.args ?? {},
		})),
	};
}

function result(
	s: number,
	id: string,
	category: "file" | "search" | null,
	ok = true,
): CanonicalEvent {
	return {
		kind: "tool_result",
		...base(s),
		result: {
			name: "tool",
			toolCategory: category,
			toolCallId: id,
			source: `tool(${id})`,
			ok,
			preview: "",
		},
	};
}

function operator(
	s: number,
	text: string,
	mode: "queue" | "now" = "queue",
	delivered = true,
): CanonicalEvent {
	return { kind: "operator_message", ...base(s), text, mode, delivered };
}

function ask(
	s: number,
	askId = "00000000-0000-0000-0000-000000000010",
	title = "rm -rf /tmp",
	detail: string | null = "/tmp",
): CanonicalEvent {
	return {
		kind: "permission_ask",
		...base(s),
		askId,
		title,
		detail,
		toolKind: null,
		expiresAt: at(s + 600),
	} as CanonicalEvent;
}

function answer(
	s: number,
	askId = "00000000-0000-0000-0000-000000000010",
	outcome: PermissionAskOutcome = "approved",
): CanonicalEvent {
	return {
		kind: "permission_answer",
		...base(s),
		askId,
		outcome,
	} as CanonicalEvent;
}

const kinds = (items: TranscriptItem[]) => items.map((i) => i.kind);
const ended = { status: "completed", live: false };

describe("the line an allowed call leaves", () => {
	const lines = (title: string, outcome: PermissionAskOutcome = "allowed") =>
		deriveTranscript(
			[
				{
					...answer(1, "00000000-0000-0000-0000-000000000011", outcome),
					title,
					toolKind: "other",
				} as CanonicalEvent,
			],
			{ run: { ...ended, accessLevel: "supervised" } },
		).flatMap((i) => (i.kind === "level" ? [i.text] : []));

	it.each([
		["Claude Code", "mcp__prismalens__pl_thread_title"],
		["Codex", "mcp.prismalens.pl_thread_title"],
		["the plain form", "pl_thread_title (prismalens)"],
		["an older run", "mcp__prismalens-abcdefghij__thread_title"],
		["a lookup", "mcp__prismalens__pl_run_status"],
		["the list of agents and limits", "mcp__prismalens__pl_catalog"],
		["a list of threads", "mcp__prismalens__pl_thread_list"],
		["a thread it read", "mcp__prismalens__pl_thread_read"],
		["a wait for threads", "mcp__prismalens__pl_thread_wait"],
	])("is none for PrismaLens's housekeeping (%s)", (_by, title) => {
		expect(lines(title)).toEqual([]);
	});

	it.each([
		["a pull request it opened", "mcp__prismalens__pl_pr_create"],
		["a thread it started", "mcp.prismalens.pl_thread_start"],
		["threads it stopped", "mcp__prismalens__pl_thread_stop"],
		["another server's tool of the same name", "mcp__other__pl_thread_title"],
		["a PrismaLens tool the registry does not know", "mcp__prismalens__pl_unknown"],
		["a command", "pnpm test"],
	])("stays for %s", (_what, title) => {
		expect(lines(title)).toEqual([`Allowed at Ask always: ${title}`]);
	});

	it("stays when housekeeping was refused", () => {
		expect(lines("mcp__prismalens__pl_thread_title", "unattended")).toEqual([
			"Refused, nobody was there to approve: mcp__prismalens__pl_thread_title",
		]);
	});

	it.each([
		["Claude Code", "mcp__prismalens__pl_thread_title", { title: "Cart leak" }],
		[
			"Codex",
			"mcp.prismalens.pl_thread_title",
			{ server: "prismalens", tool: "pl_thread_title", arguments: { title: "Cart leak" } },
		],
	])("says a title %s set as one Named line", (_agent, name, args) => {
		expect(
			deriveTranscript(
				[step(1, "", [{ id: "t", name, args }]), result(2, "t", null)],
				{ run: ended },
			).map((i) => ("text" in i ? i.text : i.kind)),
		).toEqual(["Named · Cart leak"]);
	});
});

describe("deriveTranscript", () => {
	it("says so when a run kept no events", () => {
		expect(deriveTranscript([], { run: ended })).toEqual([
			{ kind: "empty", key: "empty", text: "No messages yet. Write below." },
		]);
	});

	it("still ends a failed run that kept no events with its error", () => {
		const items = deriveTranscript([], {
			run: { status: "failed", live: false, error: "not logged in" },
		});
		expect(kinds(items)).toEqual(["end"]);
	});

	it("renders the agent's text as prose", () => {
		const items = deriveTranscript([step(1, "The p99 rise starts at 14:02.")], {
			run: ended,
		});
		expect(items).toEqual([
			expect.objectContaining({
				kind: "prose",
				text: "The p99 rise starts at 14:02.",
			}),
		]);
	});

	it("folds a run of tool calls into one group with counts by category", () => {
		const items = deriveTranscript(
			[
				step(1, "", [
					{ id: "a", name: "Read a.ts" },
					{ id: "b", name: "Read b.ts" },
				]),
				result(2, "a", "file"),
				result(3, "b", "file"),
				step(4, "", [{ id: "c", name: "grep TTL" }]),
				result(5, "c", "search"),
				step(6, "", [{ id: "d", name: "git log" }]),
				result(7, "d", null, false),
				step(8, "The TTL changed."),
			],
			{ run: ended },
		);
		expect(kinds(items)).toEqual(["tools", "prose"]);
		const tools = items[0] as Extract<TranscriptItem, { kind: "tools" }>;
		expect(tools.count).toBe(4);
		expect(tools.summary).toBe(
			"read 2 files, searched 1 pattern, ran 1 command",
		);
		expect(tools.failed).toBe(1);
		expect(tools.running).toBe(0);
		expect(tools.rows.length).toBeGreaterThan(0);
	});

	it("starts a new group after prose, and marks an unanswered call unfinished when ended", () => {
		const items = deriveTranscript(
			[
				step(1, "", [{ id: "a", name: "Read a.ts" }]),
				result(2, "a", "file"),
				step(3, "Now the deploy.", [{ id: "b", name: "Read deploy.md" }]),
			],
			{ run: ended },
		);
		expect(kinds(items)).toEqual(["tools", "prose", "tools"]);
		const second = items[2] as Extract<TranscriptItem, { kind: "tools" }>;
		expect(second.running).toBe(1);
		expect(second.unfinished).toBe(true);
		expect(second.summary).toBe("1 not finished");
	});

	it("keeps an unanswered call running when the run is live", () => {
		const live = { status: "running", live: true };
		const items = deriveTranscript(
			[
				step(1, "", [{ id: "a", name: "Read a.ts" }]),
				result(2, "a", "file"),
				step(3, "Now the deploy.", [{ id: "b", name: "Read deploy.md" }]),
			],
			{ run: live },
		);
		expect(kinds(items)).toEqual(["tools", "prose", "tools"]);
		const second = items[2] as Extract<TranscriptItem, { kind: "tools" }>;
		expect(second.running).toBe(1);
		expect(second.unfinished).toBeUndefined();
		expect(second.summary).toBe("1 running");
	});

	it("marks an unanswered call unfinished before a resumed operator_message even while live", () => {
		const live = { status: "running", live: true };
		const resumedEvent: CanonicalEvent = {
			...operator(4, "Check deploy again"),
			resumed: [{ name: "api", head: "1a2b3c4" }],
		} as CanonicalEvent;
		const items = deriveTranscript(
			[
				step(1, "", [{ id: "a", name: "Read a.ts" }]),
				result(2, "a", "file"),
				step(3, "Now the deploy.", [{ id: "b", name: "Read deploy.md" }]),
				resumedEvent,
			],
			{ run: live },
		);
		const tools = items.filter((i) => i.kind === "tools") as Extract<
			TranscriptItem,
			{ kind: "tools" }
		>[];
		const second = tools[1];
		expect(second.running).toBe(1);
		expect(second.unfinished).toBe(true);
		expect(second.summary).toBe("1 not finished");
	});

	it("adds Thought for Ns before a step that followed a gap of 20s or more", () => {
		const items = deriveTranscript(
			[step(0, "First."), step(10, "Soon after."), step(48, "After a pause.")],
			{ run: ended },
		);
		expect(kinds(items)).toEqual(["prose", "prose", "thought", "prose"]);
		expect(items[2]).toMatchObject({ kind: "thought", seconds: 38 });
	});

	it("names a delegated sub-agent inline instead of folding it", () => {
		const items = deriveTranscript(
			[
				step(1, "", [
					{
						id: "t",
						name: "Task",
						args: { description: "list every cache TTL constant" },
					},
				]),
			],
			{ run: ended },
		);
		expect(items[0]).toMatchObject({
			kind: "line",
			text: "Delegated a sub-agent: list every cache TTL constant",
		});
	});

	it("shows the brief as the message that started the run and a later message as answered once prose follows", () => {
		const items = deriveTranscript(
			[
				operator(0, "Focus on the cache layer."),
				step(5, "Looking at the cache."),
				operator(20, "Check the deploy at 13:58 first."),
				step(30, "Deploy 3b7e0d carries the TTL change."),
			],
			{ run: ended },
		);
		const ops = items.filter((i) => i.kind === "operator");
		expect(ops.map((o) => o.kind === "operator" && o.state)).toEqual([
			"started",
			"answered",
		]);
	});

	it("sets operator message states: started for initial message, resumed when resumed set, delivered then answered for queued messages (#673)", () => {
		const chatItems = deriveTranscript([operator(0, "What failed?")], {
			run: ended,
		});
		const chatOps = chatItems.filter((i) => i.kind === "operator");
		expect(chatOps).toHaveLength(1);
		expect(chatOps[0]).toMatchObject({ state: "started" });

		const resumedEvent: CanonicalEvent = {
			...operator(0, "Continue investigation"),
			resumed: [{ name: "repo", head: "3b7e0d" }],
		} as CanonicalEvent;
		const resumedItems = deriveTranscript([resumedEvent], { run: ended });
		const resumedOps = resumedItems.filter((i) => i.kind === "operator");
		expect(resumedOps).toHaveLength(1);
		expect(resumedOps[0]).toMatchObject({ state: "resumed" });

		const deliveredItems = deriveTranscript(
			[
				operator(0, "Start here"),
				step(1, "First step"),
				operator(2, "Now check logs", "queue", true),
			],
			{ run: ended },
		);
		const deliveredOps = deliveredItems.filter((i) => i.kind === "operator");
		expect(deliveredOps[1]).toMatchObject({ state: "delivered" });

		const answeredItems = deriveTranscript(
			[
				operator(0, "Start here"),
				step(1, "First step"),
				operator(2, "Now check logs", "queue", true),
				step(3, "Looking at logs"),
			],
			{ run: ended },
		);
		const answeredOps = answeredItems.filter((i) => i.kind === "operator");
		expect(answeredOps[1]).toMatchObject({ state: "answered" });
	});


	it("marks sent-now and undelivered messages from their events", () => {
		const items = deriveTranscript(
			[
				step(0, "Working."),
				operator(5, "Stop reading logs.", "now"),
				operator(9, "Too late.", "queue", false),
			],
			{ run: ended },
		);
		const ops = items.filter((i) => i.kind === "operator");
		expect(ops.map((o) => o.kind === "operator" && o.state)).toEqual([
			"sent_now",
			"not_delivered",
		]);
	});

	it("shows a message the API accepted as queued until its event arrives", () => {
		const pending = [
			{ id: "p1", text: "Check the deploy.", mode: "queue" as const, at: at(9) },
		];
		const live = { status: "running", live: true };
		const before = deriveTranscript([step(0, "Working.")], {
			run: live,
			pending,
		});
		expect(before.find((i) => i.kind === "operator")).toMatchObject({
			state: "queued",
		});
		const after = deriveTranscript(
			[step(0, "Working."), operator(12, "Check the deploy.")],
			{ run: live, pending },
		);
		expect(after.filter((i) => i.kind === "operator")).toHaveLength(1);
	});

	it("ends a live run with a Thinking line counting from the last event, not from now (#874)", () => {
		const live = { status: "running", live: true };
		const items = deriveTranscript([step(0, "Working.")], { run: live });
		expect(items.at(-1)).toEqual({
			kind: "thinking",
			key: "thinking",
			since: step(0, "Working.").ts,
		});
	});

	it("ends a stopped run with who stopped it and how long it ran", () => {
		const items = deriveTranscript([step(0, "Working.")], {
			run: {
				status: "cancelled",
				live: false,
				startedAt: at(0),
				completedAt: at(252),
			},
		});
		expect(items.at(-1)).toMatchObject({
			kind: "end",
			tone: "stale",
			detail: "after 4m 12s",
		});
		expect((items.at(-1) as { text: string }).text).toMatch(
			/^Stopped by you at \d\d:\d\d$/,
		);
	});

	it("ends a stopped run once, never also as Failed (walk f26)", () => {
		const cancelled: CanonicalEvent = {
			kind: "error",
			...base(40),
			message: "investigation cancelled",
		} as CanonicalEvent;
		const items = deriveTranscript([step(0, "Working."), cancelled], {
			run: { status: "cancelled", live: false, completedAt: at(49) },
		});
		const ends = items.filter((i) => i.kind === "end");
		expect(ends).toHaveLength(1);
		expect(ends[0]).toMatchObject({ tone: "stale" });
		expect(JSON.stringify(items)).not.toContain("Failed");
	});

	it("ends a failed run with its error and the transcript path", () => {
		const items = deriveTranscript([step(0, "Working.")], {
			run: { status: "failed", live: false, error: "not logged in", id: "r1" },
		});
		expect(items.at(-1)).toMatchObject({
			kind: "end",
			tone: "failed",
			text: "Failed: not logged in",
			path: "data/runs/r1/transcript.jsonl",
		});
	});

	it("keeps the ask's place and no thinking line while it waits (#820)", () => {
		const items = deriveTranscript([step(0, "Working."), ask(10)], {
			run: { status: "running", live: true },
		});
		expect(items.filter((i) => i.kind === "ask")).toEqual([
			expect.objectContaining({ kind: "ask", askId: "00000000-0000-0000-0000-000000000010" }),
		]);
		expect(items.some((i) => i.kind === "thinking")).toBe(false);
	});

	it("lists a call once though an ask and late results come between (#673 w5-1, w5-42)", () => {
		// As stored for a walk run: the call, two early updates, the ask, its denial, the refusal.
		const call = { id: "toolu_1", name: "Terminal" };
		const events = [
			step(0, "", [call]),
			ask(1, "00000000-0000-0000-0000-000000000011", "curl -s x", "curl -s x"),
			answer(600, "00000000-0000-0000-0000-000000000011", "timed_out"),
			step(601, "", [{ ...call, args: { command: "curl -s x" } }]),
			result(601, "toolu_1", null, false),
			step(602, "The query was denied.", [{ id: "toolu_2", name: "Terminal" }]),
			result(603, "toolu_2", null),
		];
		const items = deriveTranscript(events, { run: ended });
		const calls = items.flatMap((i) => (i.kind === "tools" ? i.callIds : []));
		expect(calls).toEqual(["toolu_1", "toolu_2"]);
	});

	it("shows a queued message from its event until it is delivered (#673 w5-15)", () => {
		const id = "0d4f6f0e-3c1e-4f7e-9a51-2b1f6d1e9c11";
		const queued = {
			kind: "message_queued",
			...base(5),
			messageId: id,
			text: "check the pool",
		} as CanonicalEvent;
		const waiting = deriveTranscript([step(0, "Working."), queued], {
			run: { status: "running", live: true },
		});
		expect(waiting.find((i) => i.kind === "operator")).toMatchObject({
			text: "check the pool",
			state: "queued",
		});
		const delivered = deriveTranscript(
			[
				step(0, "Working."),
				queued,
				{ ...operator(9, "check the pool"), messageId: id } as CanonicalEvent,
			],
			{ run: { status: "running", live: true } },
		);
		expect(
			delivered.filter((i) => i.kind === "operator").map((i) => i.kind === "operator" && i.state),
		).toEqual(["delivered"]);
	});

	it("reads a queued message on an ended run as never delivered (#820)", () => {
		const queued = {
			kind: "message_queued",
			...base(5),
			messageId: "0d4f6f0e-3c1e-4f7e-9a51-2b1f6d1e9c12",
			text: "still there?",
		} as CanonicalEvent;
		const items = deriveTranscript([step(0, "Working."), queued], {
			run: ended,
		});
		expect(items.find((i) => i.kind === "operator")).toMatchObject({
			state: "not_delivered",
		});
	});

	it("keeps a delegation one line when its call is re-announced", () => {
		const items = deriveTranscript(
			[
				step(0, "", [{ id: "t1", name: "Task" }]),
				step(1, "", [{ id: "t1", name: "Check the pool", args: { description: "Check the pool" } }]),
			],
			{ run: ended },
		);
		expect(kinds(items)).toEqual(["line"]);
	});

	it("names the model the way the picker does (#673 w5-3)", () => {
		const config = {
			kind: "session_config",
			...base(0),
			option: "model",
			value: "haiku",
			accepted: true,
		} as CanonicalEvent;
		const items = deriveTranscript([config], {
			run: ended,
			modelName: (id) => (id === "haiku" ? "Haiku 5.5" : id),
		});
		expect(items[0]).toMatchObject({
			text: "The agent took model Haiku 5.5",
		});
	});
});

describe("runStepText", () => {
	it("names the tool in flight, then thinking, then rots past 90s", () => {
		const calling = [step(0, "", [{ id: "a", name: "Read src/x.ts" }])];
		expect(runStepText(calling, T0 + 2000)).toEqual({
			text: "read src/x.ts",
			stale: false,
		});
		const thinking = [...calling, result(1, "a", "file")];
		expect(runStepText(thinking, T0 + 3000)).toEqual({
			text: "thinking",
			stale: false,
		});
		expect(runStepText(thinking, T0 + 131_000)).toEqual({
			text: "no step for 2m 10s",
			stale: true,
		});
		expect(runStepText(thinking, T0, { streamLost: true })?.stale).toBe(true);
	});

	it("ages the agent's quiet from its own last event, not your queued message (#820)", () => {
		const events = [
			step(0, "", [{ id: "a", name: "Read x" }]),
			result(1, "a", "file"),
			{
				kind: "message_queued",
				...base(170),
				messageId: "0d4f6f0e-3c1e-4f7e-9a51-2b1f6d1e9c13",
				text: "are you stuck?",
			} as CanonicalEvent,
		];
		expect(runStepText(events, T0 + 181_000)?.stale).toBe(true);
	});

	it("is not stale for a 10-minute-old permission_ask (#673 w21)", () => {
		const events = [ask(0)];
		expect(runStepText(events, T0 + 600_000)).toEqual({
			text: "waiting for your approval",
			stale: false,
		});
	});
});

describe("unmatchedPending", () => {
	const pending = (id: string, text: string, undelivered = false) => ({
		id,
		text,
		mode: "queue" as const,
		at: at(0),
		undelivered,
	});

	it("lets one event answer one pending message of the same text", () => {
		const left = unmatchedPending(
			[operator(1, "yes")],
			[pending("a", "yes"), pending("b", "yes ")],
		);
		expect(left.map((p) => p.id)).toEqual(["b"]);
	});

	it("keeps a refused message even when an earlier one with its text arrived", () => {
		const left = unmatchedPending(
			[operator(1, "yes")],
			[pending("a", "yes"), pending("b", "yes", true)],
		);
		expect(left.map((p) => p.id)).toEqual(["b"]);
	});
});

describe("summarizeTools", () => {
	it("summarizes file results in order: read, wrote, edited, deleted, moved (#673)", () => {
		const results = [
			{ name: "Write /tmp/x", toolCategory: "file" as const, toolCallId: "1", source: "1", ok: true, preview: "" },
			{ name: "Edit `/a.ts`", toolCategory: "file" as const, toolCallId: "2", source: "2", ok: true, preview: "" },
			{ name: "Read /b.ts", toolCategory: "file" as const, toolCallId: "3", source: "3", ok: true, preview: "" },
		];
		expect(summarizeTools(results)).toBe("read 1 file, wrote 1 file, edited 1 file");
	});

	it("formats deleted and moved file counts in order", () => {
		const results = [
			{ name: "rm /tmp/old", toolCategory: "file" as const, toolCallId: "1", source: "1", ok: true, preview: "" },
			{ name: "mv /tmp/a /tmp/b", toolCategory: "file" as const, toolCallId: "2", source: "2", ok: true, preview: "" },
			{ name: "write /tmp/new", toolCategory: "file" as const, toolCallId: "3", source: "3", ok: true, preview: "" },
			{ name: "read /tmp/b", toolCategory: "file" as const, toolCallId: "4", source: "4", ok: true, preview: "" },
			{ name: "edit /tmp/b", toolCategory: "file" as const, toolCallId: "5", source: "5", ok: true, preview: "" },
		];
		expect(summarizeTools(results)).toBe(
			"read 1 file, wrote 1 file, edited 1 file, deleted 1 file, moved 1 file",
		);
	});

	it("formats unanswered calls as not finished when ended is true", () => {
		const results = [
			{ name: "read /tmp/b", toolCategory: "file" as const, toolCallId: "1", source: "1", ok: true, preview: "" },
			null,
		];
		expect(summarizeTools(results, { ended: true })).toBe("read 1 file, 1 not finished");
	});
});

describe("fileVerb", () => {
	it("identifies file verbs from tool names and defaults to read (#673)", () => {
		expect(fileVerb("Write /tmp/x")).toBe("write");
		expect(fileVerb("`Edit` x")).toBe("edit");
		expect(fileVerb("Read /b.ts")).toBe("read");
		expect(fileVerb("grep TTL")).toBe("read");
		expect(fileVerb("editor_view /x")).toBe("read");
		expect(fileVerb("created_files")).toBe("read");
		expect(fileVerb("str_replace_editor")).toBe("edit");
		expect(fileVerb("write_file /x")).toBe("write");
	});
});

describe("unfence", () => {
	it("strips code fences including language tags and leaves unfenced text unchanged (#673)", () => {
		expect(unfence("```\nExit code 1\n```")).toBe("Exit code 1");
		expect(unfence("```bash\nls\n```")).toBe("ls");
		expect(unfence("no fences")).toBe("no fences");
	});
});


describe("an Ask on a stopped reportless investigation (#804 OBJ-028)", () => {
	const stop = (s: number): CanonicalEvent =>
		({ kind: "error", ...base(s), message: "investigation cancelled" }) as CanonicalEvent;
	const failure = (s: number, message: string): CanonicalEvent =>
		({ kind: "error", ...base(s), message }) as CanonicalEvent;
	const stopped = {
		status: "cancelled",
		live: false,
		kind: "report",
		startedAt: at(0),
		completedAt: at(28),
		continuable: true,
		lastTurnOutcome: "error",
	};
	const endTexts = (items: TranscriptItem[]) =>
		items.flatMap((i) => (i.kind === "end" ? [i.text] : []));

	it("shows the Ask's own error under it, after the original Stop where it happened", () => {
		const items = deriveTranscript(
			[step(0, "Working."), stop(28), operator(600, "What did you find?"), failure(610, "the agent crashed")],
			{ run: stopped },
		);
		const texts = endTexts(items);
		expect(texts).toHaveLength(2);
		expect(texts[0]).toMatch(/^Stopped by you at \d\d:\d\d$/);
		expect(texts[1]).toBe("The agent stopped: the agent crashed. Reply to try again.");
		// The Stop sits before the question, the error after it.
		const order = items.map((i) => (i.kind === "end" ? i.text : i.kind));
		expect(order.indexOf("operator")).toBeGreaterThan(order.indexOf(texts[0] as string));
		expect(order.at(-1)).toBe("The agent stopped: the agent crashed. Reply to try again.");
		expect(items.at(-1)).toMatchObject({
			hint: "Continue to finish the report, or ask about what it found.",
		});
	});

	it("with the Ask's terminal event dropped, still says the last message ended in an error", () => {
		const items = deriveTranscript(
			[step(0, "Working."), stop(28), operator(600, "What did you find?")],
			{ run: stopped },
		);
		const texts = endTexts(items);
		expect(texts[0]).toMatch(/^Stopped by you at /);
		expect(texts.at(-1)).toBe("The agent stopped on your last message");
		expect(items.at(-1)?.kind).toBe("end");
	});

	// The follow-up's own first message marks it, so a dropped Stop event changes nothing (#804 OBJ-028).
	const ask = (s: number): CanonicalEvent =>
		({ ...operator(s, "What did you find?"), resumed: [] }) as CanonicalEvent;
	it.each([
		["present", [failure(610, "the agent crashed")], "The agent stopped: the agent crashed. Reply to try again."],
		["dropped", [], "The agent stopped on your last message"],
	] as const)("with the Stop's own event dropped and the Ask's error %s, the standing precedes the Ask and its end follows it", (_case, tail, last) => {
		const items = deriveTranscript([step(0, "Working."), ask(600), ...tail], { run: stopped });
		const order = items.map((i) => (i.kind === "end" ? i.text : i.kind));
		const standing = order.findIndex((t) => /^Stopped by you at /.test(t));
		expect(standing).toBeGreaterThan(-1);
		expect(standing).toBeLessThan(order.indexOf("operator"));
		expect(order.at(-1)).toBe(last);
		expect(endTexts(items)).toHaveLength(2);
	});

	it("an answered Ask adds no end line", () => {
		const items = deriveTranscript(
			[step(0, "Working."), stop(28), operator(600, "What did you find?"), step(610, "The pool.")],
			{ run: { ...stopped, lastTurnOutcome: "answered" } },
		);
		expect(endTexts(items)).toHaveLength(1);
	});
});

describe("Send now carries the queued message (#673 walk 4)", () => {
	it("carries an immediately preceding delivered queued message into mode now (#673 walk 4)", () => {
		// A and B both become mode now and then answered once the agent answers.
		const items = deriveTranscript(
			[
				operator(0, "Investigate cache issue"),
				step(1, "Starting investigation."),
				operator(2, "Message A", "queue", true),
				operator(2, "Message B", "now", true),
				step(3, "Answering both messages."),
			],
			{ run: ended },
		);
		const ops = items.filter((i) => i.kind === "operator") as Extract<
			TranscriptItem,
			{ kind: "operator" }
		>[];
		expect(ops).toHaveLength(3);
		expect(ops[1]).toMatchObject({
			text: "Message A",
			mode: "now",
			state: "answered",
		});
		expect(ops[2]).toMatchObject({
			text: "Message B",
			mode: "now",
			state: "answered",
		});
	});

	it("does not carry a queued message if agent prose intervenes (#673 walk 4)", () => {
		// Agent prose between A and B leaves A in mode queue.
		const items = deriveTranscript(
			[
				operator(0, "Investigate cache issue"),
				step(1, "Starting investigation."),
				operator(2, "Message A", "queue", true),
				step(3, "Intermediate prose."),
				operator(4, "Message B", "now", true),
			],
			{ run: ended },
		);
		const ops = items.filter((i) => i.kind === "operator") as Extract<
			TranscriptItem,
			{ kind: "operator" }
		>[];
		expect(ops).toHaveLength(3);
		expect(ops[1]).toMatchObject({
			text: "Message A",
			mode: "queue",
			state: "answered",
		});
		expect(ops[2]).toMatchObject({
			text: "Message B",
			mode: "now",
			state: "sent_now",
		});
	});

	it("does not carry over the run brief when send now arrives directly after it (#673 walk 4)", () => {
		// The brief keeps state started and mode queue because it is not delivered.
		const items = deriveTranscript(
			[
				operator(0, "Initial brief", "queue", true),
				operator(1, "Message B", "now", true),
			],
			{ run: ended },
		);
		const ops = items.filter((i) => i.kind === "operator") as Extract<
			TranscriptItem,
			{ kind: "operator" }
		>[];
		expect(ops).toHaveLength(2);
		expect(ops[0]).toMatchObject({
			text: "Initial brief",
			mode: "queue",
			state: "started",
		});
		expect(ops[1]).toMatchObject({
			text: "Message B",
			mode: "now",
			state: "sent_now",
		});
	});

	it("does not carry an undelivered queued message preceding send now (#673 walk 4)", () => {
		// Message A with delivered false keeps mode queue and state not_delivered.
		const items = deriveTranscript(
			[
				operator(0, "Initial brief"),
				step(1, "Starting investigation."),
				operator(2, "Message A", "queue", false),
				operator(3, "Message B", "now", true),
			],
			{ run: ended },
		);
		const ops = items.filter((i) => i.kind === "operator") as Extract<
			TranscriptItem,
			{ kind: "operator" }
		>[];
		expect(ops).toHaveLength(3);
		expect(ops[1]).toMatchObject({
			text: "Message A",
			mode: "queue",
			state: "not_delivered",
		});
		expect(ops[2]).toMatchObject({
			text: "Message B",
			mode: "now",
			state: "sent_now",
		});
	});
});


describe("the spine's PrismaLens calls (#1020)", () => {
	const gateway = (s: number, name: string, output: string, isError = false): CanonicalEvent => ({
		kind: "harness_tool_call",
		...base(s),
		server: "prismalens-1",
		name,
		at: at(s),
		turn: "first",
		output,
		isError,
	});

	it("gives a PrismaLens call no step carries its own row with its outcome; a carried one stays the step", () => {
		const items = deriveTranscript([
			step(0, "", [{ id: "c1", name: "mcp__prismalens-1__run_status" }]),
			gateway(1, "pl_run_status", "Running on the first turn"),
			gateway(2, "pl_usage_read", "3 entries\nmore"),
			gateway(3, "pl_citation_read", "", true),
		]);
		const rows = items.filter((i) => i.kind === "gateway");
		expect(rows).toEqual([
			expect.objectContaining({ name: "pl_usage_read", node: "knowledge", outcome: "3 entries" }),
			expect.objectContaining({ name: "pl_citation_read", node: "failed", failed: true, outcome: "Failed" }),
		]);
		expect(items.find((i) => i.kind === "tools")).toMatchObject({ at: at(0), until: at(0) });
	});

	it("keeps a failed record call as a failed row, since no finding or page came of it", () => {
		const rows = deriveTranscript([
			gateway(1, "pl_evidence_record", "refused", true),
			gateway(2, "pl_hypothesis_record", "refused", true),
			gateway(3, "pl_artifact_publish", "refused", true),
		]).filter((i) => i.kind === "gateway");
		expect(rows).toHaveLength(3);
		expect(rows.every((r) => r.node === "failed" && r.failed)).toBe(true);
	});
});

describe("the live status after a message PrismaLens wrote", () => {
	it.each(["action_refused", "subagents_done"])(
		"reads thinking, not reading your message, with a %s note newest",
		(cause) => {
			const note = {
				kind: "operator_message",
				...base(2),
				text: "[PrismaLens] Go on.",
				mode: "queue",
				delivered: true,
				origin: { kind: "system" },
				via: { harness: "opencode", model: null, accessLevel: "supervised", cause },
			} as CanonicalEvent;
			expect(runStepText([step(1, "Looking."), note], T0 + 3000)).toEqual({
				text: "thinking",
				stale: false,
			});
		},
	);
});

describe("who sent a waiting message now, on the thread that got it", () => {
	const alpha = { kind: "thread" as const, id: "a", name: "Alpha" };
	const carried = (nowBy?: object) =>
		({
			kind: "operator_message",
			...base(1),
			text: "check it",
			mode: "queue",
			delivered: true,
			messageId: "m1",
			origin: alpha,
			...(nowBy ? { nowBy } : {}),
		}) as CanonicalEvent;
	const card = {
		kind: "thread_message",
		...base(2),
		direction: "received",
		type: "message",
		peerId: "a",
		peerLink: "/threads/a",
		peerTitle: "Alpha",
		text: "check it",
		mode: "queue",
		messageId: "m1",
	} as CanonicalEvent;
	const marks = (events: CanonicalEvent[]) =>
		deriveTranscript(events, { run: ended, nodes: () => true }).flatMap((i) =>
			i.kind === "node" && i.event.kind === "thread_message"
				? [i.nowBy ?? null]
				: [],
		);

	it.each<[string, object | undefined, string | null]>([
		["the person", { kind: "person" }, "you"],
		["another thread", { kind: "thread", id: "b", name: "Beta" }, "Beta"],
		["its own sender", alpha, null],
		["nobody", undefined, null],
	])("marks the card for %s, in either order of the two events", (_, nowBy, mark) => {
		expect(marks([carried(nowBy), { ...card, ...base(2) }])).toEqual([mark]);
		expect(marks([{ ...card, ...base(1) }, { ...carried(nowBy), ...base(2) }])).toEqual([mark]);
	});

	it("marks the row drawn from the message itself when no card is recorded", () => {
		// Not the thread's opening message, which stays the opening one.
		const opening = {
			...carried(),
			...base(0),
			messageId: "m0",
			origin: { kind: "person" },
		} as CanonicalEvent;
		const later = {
			...carried({ kind: "person" }),
			...base(1),
			messageId: undefined,
		} as CanonicalEvent;

		expect(marks([opening, later])).toEqual(["you"]);
	});
});
