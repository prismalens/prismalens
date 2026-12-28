// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, CanonicalEventSchema } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import {
	queuedMessages,
	deriveStreamView,
	deriveTranscript,
	latestAgentText,
	pinnedTo,
	type TranscriptItem,
} from "./thread-events";
import { formatClock, formatDayClock } from "./format-time";

const RUN_ID = "00000000-0000-0000-0000-000000000001";


function agentStep(branchId: string, seq: number, text: string): CanonicalEvent {
	return {
		kind: "agent_step",
		runId: RUN_ID,
		branchId,
		path: [],
		seq,
		label: null,
		text,
		toolCalls: [],
		ts: "2026-08-22T00:00:00Z",
	};
}

describe("deriveStreamView", () => {
	it("treats no events as a single flat, empty list", () => {
		const view = deriveStreamView([]);

		expect(view.isMultiBranch).toBe(false);
		expect(view.flatRows).toEqual([]);
	});

	it("renders one 'root' branch flat", () => {
		const view = deriveStreamView([
			agentStep("root", 0, "Mapping services"),
			agentStep("root", 1, "Reading the pool"),
		]);

		expect(view.isMultiBranch).toBe(false);
		expect(view.flatRows.map((row) => row.message)).toEqual([
			"Mapping services",
			"Reading the pool",
		]);
	});

	// The first branch of a live fan-out is emitted alone before its siblings.
	it("renders one 'b0' branch flat — a first branch is not yet a fan-out", () => {
		const view = deriveStreamView([agentStep("b0", 0, "Mapping services")]);

		expect(view.isMultiBranch).toBe(false);
		expect(view.flatRows.map((row) => row.message)).toEqual([
			"Mapping services",
		]);
	});

	// A cancelled run's terminal event carries branchId "supervisor".
	it("renders one 'supervisor' branch flat", () => {
		const view = deriveStreamView([
			agentStep("supervisor", 0, "Cancelling thread"),
		]);

		expect(view.isMultiBranch).toBe(false);
		expect(view.flatRows).toHaveLength(1);
	});

	it("switches to per-branch grouping once a second branch appears", () => {
		const view = deriveStreamView([
			agentStep("b0", 0, "Mapping services"),
			agentStep("b1", 0, "Correlating deploys"),
		]);

		expect(view.isMultiBranch).toBe(true);
		expect(view.flatRows).toEqual([]);
		expect(view.branches.map((branch) => branch.branchId)).toEqual([
			"b0",
			"b1",
		]);
	});

	it("shows an answer's JSON as text", () => {
		const config = 'Config:\n{"retries":3}';
		const fenced = '```json\n{"status":"ok"}\n```';
		const view = deriveStreamView([
			agentStep("main", 1, config),
			agentStep("main", 2, fenced),
		]);
		expect(view.flatRows.map((row) => row.message)).toEqual([config, fenced]);
	});

	// The badge only ever prints "N branches", so N is never 1.
	it("never reports a multi-branch view with a single branch", () => {
		for (const branchId of ["root", "b0", "supervisor"]) {
			const view = deriveStreamView([agentStep(branchId, 0, "step")]);
			expect(view.branches).toHaveLength(1);
			expect(view.isMultiBranch).toBe(false);
		}
	});
});

describe("pinnedTo for newer-run line (#673 w27)", () => {
	it("returns undefined when workspace is missing or has no repos", () => {
		expect(pinnedTo(undefined)).toBeUndefined();
		expect(pinnedTo(null)).toBeUndefined();
		expect(pinnedTo({ repos: [] })).toBeUndefined();
	});

	it("derives sha7 for a single repo", () => {
		expect(
			pinnedTo({ repos: [{ name: "frontend", head: "1234567890abcdef" }] }),
		).toBe("1234567");
	});

	it("derives repo names and short shas for multiple repos", () => {
		expect(
			pinnedTo({
				repos: [
					{ name: "api", head: "1a2b3c4d5e6f" },
					{ name: "worker", head: "5d6e7f8a9b0c" },
				],
			}),
		).toBe("api@1a2b3c4, worker@5d6e7f8");
	});
});

describe("deriveTranscript: a first message that starts again", () => {
	const said = (seq: number, text: string, delivered: boolean) =>
		({
			kind: "operator_message",
			runId: RUN_ID,
			branchId: "run",
			path: [],
			seq,
			label: null,
			ts: "2026-08-22T00:00:00Z",
			text,
			mode: "queue",
			delivered,
		}) as CanonicalEvent;
	const sent = (events: CanonicalEvent[]) =>
		deriveTranscript(events).flatMap((i) =>
			i.kind === "operator" ? [[i.text, i.state]] : [],
		);

	it("shows once, as started, when no agent ran before it", () => {
		expect(sent([said(1, "go", false), said(2, "go", true)])).toEqual([
			["go", "started"],
		]);
	});

	it("keeps an undelivered message that says something else, or that follows an agent's step", () => {
		expect(sent([said(1, "go", false), said(2, "stop", true)])).toEqual([
			["go", "not_delivered"],
			["stop", "delivered"],
		]);
		expect(
			sent([agentStep("run", 1, "Hi"), said(2, "go", false), said(3, "go", true)]),
		).toEqual([
			["go", "not_delivered"],
			["go", "delivered"],
		]);
	});
});

describe("deriveTranscript: handoff record", () => {
	it("handoff-L3: resumed with via.handoff pushes a line item with the handoff record and no divider", () => {
		const ts = "2026-08-22T14:31:00Z";
		const events: CanonicalEvent[] = [
			{
				kind: "operator_message",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				label: null,
				ts,
				text: "continue thread",
				mode: "now",
				delivered: true,
				resumed: [{ name: "repo", head: "1234567" }],
				via: {
					harness: "codex",
					model: "gpt-6.1",
					accessLevel: "auto",
					handoff: {
						from: "claude-code",
						carried: "your message and 2 replies",
						omitted: null,
					},
				},
			},
		];

		const items = deriveTranscript(events, {
			agentName: (id: string) =>
				({ codex: "Codex", "claude-code": "Claude Code" })[id] ?? id,
			modelName: () => "GPT-6.1",
		});

		const lineItems = items.filter((item) => item.kind === "line");
		const dividerItems = items.filter((item) => item.kind === "divider");

		expect(lineItems).toHaveLength(1);
		expect(lineItems[0]).toEqual({
			kind: "line",
			key: "handoff-main-1",
			text: `Codex, GPT-6.1, took over from Claude Code at ${formatClock(ts)}, in a fresh session. It got your message and 2 replies.`,
		});
		expect(dividerItems).toHaveLength(0);
	});

	it("handoff-L3: resumed without via pushes a divider starting with 'Resumed in the same session' and no handoff line", () => {
		const ts = "2026-08-22T14:31:00Z";
		const events: CanonicalEvent[] = [
			{
				kind: "operator_message",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				label: null,
				ts,
				text: "continue thread",
				mode: "now",
				delivered: true,
				resumed: [{ name: "repo", head: "1234567" }],
			},
		];

		const items = deriveTranscript(events);

		const lineItems = items.filter((item) => item.kind === "line");
		const dividerItems = items.filter((item) => item.kind === "divider");

		expect(lineItems).toHaveLength(0);
		expect(dividerItems).toHaveLength(1);
		expect(dividerItems[0]?.text.startsWith("Resumed in the same session")).toBe(
			true,
		);
	});

	it("handoff-L3: via.handoff with null from and model produces the expected handoff line text", () => {
		const ts = "2026-08-22T14:31:00Z";
		const events: CanonicalEvent[] = [
			{
				kind: "operator_message",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				label: null,
				ts,
				text: "continue thread",
				mode: "now",
				delivered: true,
				resumed: [{ name: "repo", head: "1234567" }],
				via: {
					harness: "codex",
					model: null,
					accessLevel: "auto",
					handoff: {
						from: null,
						carried: "your message",
						omitted: null,
					},
				},
			},
		];

		const items = deriveTranscript(events, {
			agentName: (id: string) => ({ codex: "Codex" })[id] ?? id,
		});

		const lineItems = items.filter((item) => item.kind === "line");
		expect(lineItems).toHaveLength(1);
		expect(lineItems[0]).toEqual({
			kind: "line",
			key: "handoff-main-1",
			text: `Codex, took over at ${formatClock(ts)}, in a fresh session. It got your message.`,
		});
	});

	it("session_config removal decrements stored inboundAt indexes so later inbound updates preserve the divider (#1166)", () => {
		const events: CanonicalEvent[] = [
			{
				kind: "session_config",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				label: null,
				ts: "2026-11-17T10:00:00.000Z",
				option: "model",
				value: "opus",
				accepted: true,
			},
			{
				kind: "message_inbound",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 2,
				label: null,
				ts: "2026-11-17T10:00:01.000Z",
				messageId: "m1",
				source: "child",
				state: "waiting",
				arrivedAt: "2026-11-17T10:00:01.000Z",
				from: { id: "c1", name: "DB Checker", link: "/threads/c1" },
				text: "Report m1 pending",
				line: "Waiting",
			},
			{
				kind: "session_opened",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 3,
				label: null,
				ts: "2026-11-17T10:00:02.000Z",
				carrier: "event",
				how: "load",
				cause: "limit",
				harness: "claude-code",
				model: "opus",
				modelFrom: "sonnet",
			},
			{
				kind: "message_inbound",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 4,
				label: null,
				ts: "2026-11-17T10:00:03.000Z",
				messageId: "m1",
				source: "child",
				state: "delivered",
				arrivedAt: "2026-11-17T10:00:01.000Z",
				from: { id: "c1", name: "DB Checker", link: "/threads/c1" },
				text: "Report m1 finished",
				line: "Delivered",
			},
		];

		const items = deriveTranscript(events);
		const inbounds = items.filter((i) => i.kind === "inbound");
		const dividers = items.filter((i) => i.kind === "divider");

		expect(inbounds).toHaveLength(1);
		expect(inbounds[0]?.row.state).toBe("delivered");
		expect(inbounds[0]?.row.text).toBe("Report m1 finished");
		expect(dividers).toHaveLength(1);
		expect(items).toHaveLength(2);
		expect(items[0]?.kind).toBe("inbound");
		expect(items[1]?.kind).toBe("divider");
	});

	it("shows no row for a waiting message the person removed, and later messages keep theirs", () => {
		const inbound = (
			seq: number,
			messageId: string,
			state: "waiting" | "delivered" | "failed",
			cause?: "busy" | "removed" | "settled",
		): CanonicalEvent => ({
			kind: "message_inbound",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq,
			label: null,
			ts: "2026-11-17T10:00:00.000Z",
			messageId,
			source: "schedule",
			state,
			arrivedAt: "2026-11-17T10:00:00.000Z",
			text: `Check ${messageId}`,
			line: state,
			...(cause ? { cause } : {}),
		});
		const rows = (events: CanonicalEvent[]) =>
			deriveTranscript(events).map((i) => (i.kind === "inbound" ? [i.row.messageId, i.row.state] : i.kind));
		const waiting = [inbound(1, "m1", "waiting", "busy"), inbound(2, "m2", "waiting", "busy")];

		expect(rows([...waiting, inbound(3, "m1", "failed", "removed"), inbound(4, "m2", "delivered")])).toEqual([
			["m2", "delivered"],
		]);
		expect(rows([inbound(3, "m1", "failed", "removed")])).toEqual(["empty"]);
		const queued = {
			...inbound(2, "m1", "waiting"),
			kind: "message_queued",
			text: "Check m1",
		} as unknown as CanonicalEvent;
		const withdrawn = { ...queued, seq: 3, kind: "message_withdrawn" } as unknown as CanonicalEvent;
		expect(rows([inbound(1, "m1", "waiting", "busy"), queued, withdrawn, inbound(4, "m1", "failed", "removed")])).toEqual([
			"empty",
		]);
		expect(rows([...waiting, inbound(3, "m1", "failed", "settled")])).toEqual([
			["m1", "failed"],
			["m2", "waiting"],
		]);
	});

	it("preserves prEvents carry-over and inboundAt index when message_inbound updates (#1179)", () => {
		const prEvents = [
			{
				prId: "pr-1",
				pr: "acme/subs#7",
				url: "https://github.com/acme/subs/pull/7",
				subscriptionIds: ["sub-1"],
				delivery: "wake" as const,
				items: [
					{
						id: 1,
						kind: "comment" as const,
						author: "alice",
						at: "2026-11-17T10:00:00.000Z",
					},
				],
				more: [],
				superseded: 0,
			},
		];
		const events: CanonicalEvent[] = [
			{
				kind: "message_inbound",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				label: null,
				ts: "2026-11-17T10:00:01.000Z",
				messageId: "m_pr",
				source: "pr",
				state: "waiting",
				arrivedAt: "2026-11-17T10:00:01.000Z",
				text: "1 new event on PR #7",
				line: "Waiting",
				prEvents,
			},
			{
				kind: "session_config",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 2,
				label: null,
				ts: "2026-11-17T10:00:02.000Z",
				option: "model",
				value: "opus",
				accepted: true,
			},
			{
				kind: "message_inbound",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 3,
				label: null,
				ts: "2026-11-17T10:00:03.000Z",
				messageId: "m_pr",
				source: "pr",
				state: "delivered",
				arrivedAt: "2026-11-17T10:00:01.000Z",
				text: "1 new event on PR #7",
				line: "Delivered",
				// prEvents omitted in update: carries over from prev
			},
		];

		const items = deriveTranscript(events);
		const inbounds = items.filter((i) => i.kind === "inbound");
		expect(inbounds).toHaveLength(1);
		expect(inbounds[0]?.row.state).toBe("delivered");
		// prEvents carried over from initial waiting event
		expect(inbounds[0]?.row.prEvents).toEqual(prEvents);
		// inboundAt kept it at the original index
		expect(items[0]?.kind).toBe("inbound");
		expect(items[0]?.key).toBe("inbound-m_pr");
	});

	it("says what a settle ended in one quiet line, without the advice meant for the agent", () => {
		const items = deriveTranscript([
			{
				runId: RUN_ID,
				branchId: "main",
				path: [],
				label: null,
				kind: "jobs_ended",
				seq: 1,
				ts: "2026-11-17T10:00:00.000Z",
				text: "Settling ended 1 PR watch and 1 cron job (nightly v1.2 check). Re-arm what you still need.",
			},
		] as unknown as CanonicalEvent[]);
		expect(items.filter((i) => i.kind === "divider")).toEqual([
			{
				kind: "divider",
				key: "jobs-ended-main-1",
				text: "Settling ended 1 PR watch and 1 cron job (nightly v1.2 check)",
			},
		]);
	});

	it("keeps a schedule's whole name in that line, whatever it says", () => {
		const items = deriveTranscript([
			{
				runId: RUN_ID,
				branchId: "main",
				path: [],
				label: null,
				kind: "jobs_ended",
				seq: 1,
				ts: "2026-11-17T10:00:00.000Z",
				text: "Settling ended 1 cron job (Nightly. Re-arm check). Re-arm what you still need.",
			},
		] as unknown as CanonicalEvent[]);
		expect(
			items.flatMap((i) => (i.kind === "divider" ? [i.text] : [])),
		).toEqual(["Settling ended 1 cron job (Nightly. Re-arm check)"]);
	});

	it("two PR messages during a compaction: the compaction's end keeps each message's row lookup on its own row (#1185)", () => {
		const base = { runId: RUN_ID, branchId: "main", path: [] as string[], label: null };
		const pr = (n: number) => [
			{
				prId: `pr-${n}`,
				pr: `acme/subs#${n}`,
				url: `https://github.com/acme/subs/pull/${n}`,
				subscriptionIds: [`sub-${n}`],
				delivery: "wake" as const,
				items: [{ id: n, kind: "comment" as const, author: "alice", at: "2026-11-17T10:00:00.000Z" }],
				more: [],
				superseded: 0,
			},
		];
		const inbound = (seq: number, id: string, text: string, prEvents?: ReturnType<typeof pr>): CanonicalEvent => ({
			...base,
			kind: "message_inbound",
			seq,
			ts: `2026-11-17T10:00:0${seq}.000Z`,
			messageId: id,
			source: "pr",
			state: "waiting",
			arrivedAt: "2026-11-17T10:00:01.000Z",
			text,
			line: "Waiting",
			...(prEvents ? { prEvents } : {}),
		});
		const compaction = (seq: number, phase: "started" | "completed"): CanonicalEvent => ({
			...base,
			kind: "compaction",
			seq,
			ts: `2026-11-17T10:00:0${seq}.000Z`,
			phase,
			method: "agent_command",
		});
		const items = deriveTranscript(
			[
				compaction(1, "started"),
				inbound(2, "m1", "PR 1 event", pr(1)),
				inbound(3, "m2", "PR 2 event", pr(2)),
				compaction(4, "completed"),
				inbound(5, "m1", "PR 1 event, again"),
			],
			{ nodes: () => true },
		);
		const rows = items.flatMap((i) => (i.kind === "inbound" ? [i.row] : []));
		expect(rows.map((r) => [r.messageId, r.text, r.prEvents?.[0]?.prId])).toEqual([
			["m1", "PR 1 event, again", "pr-1"],
			["m2", "PR 2 event", "pr-2"],
		]);
	});

	it("draws one divider for compact-before-send: session_opened then compaction then operator_message (#1166)", () => {
		const events: CanonicalEvent[] = [
			{
				kind: "session_opened",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				label: null,
				ts: "2026-11-17T10:00:00.000Z",
				carrier: "event",
				how: "load",
				cause: "compact",
				harness: "claude-code",
				model: "opus",
				modelFrom: "sonnet",
			},
			{
				kind: "compaction",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 2,
				label: null,
				ts: "2026-11-17T10:00:01.000Z",
				phase: "started",
				method: "agent_command",
			},
			{
				kind: "compaction",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 3,
				label: null,
				ts: "2026-11-17T10:00:02.000Z",
				phase: "completed",
				method: "agent_command",
			},
			{
				kind: "operator_message",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 4,
				label: null,
				ts: "2026-11-17T10:00:03.000Z",
				text: "Go on",
				mode: "queue",
				delivered: true,
				resumed: [],
				via: {
					harness: "claude-code",
					model: "opus",
					accessLevel: null,
				},
			},
		];

		const items = deriveTranscript(events);
		const dividers = items.filter((i) => i.kind === "divider");
		expect(dividers).toHaveLength(1);
	});

	it("thread_message with messageId m1 plus operator_message with messageId m1 produces exactly one node item of kind thread_message and no operator item (#1024)", () => {
		const threadMsg = {
			kind: "thread_message",
			messageId: "m1",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 1,
			ts: "2026-08-22T14:30:00Z",
		} as unknown as CanonicalEvent;

		const opMsg: CanonicalEvent = {
			kind: "operator_message",
			messageId: "m1",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 2,
			label: null,
			ts: "2026-08-22T14:30:01Z",
			text: "Operator says hello",
			mode: "now",
			delivered: true,
		};

		const items = deriveTranscript([threadMsg, opMsg], { nodes: () => true });
		const nodeItems = items.filter((i) => i.kind === "node");
		const operatorItems = items.filter((i) => i.kind === "operator");

		expect(nodeItems).toHaveLength(1);
		expect(nodeItems[0]?.event.kind).toBe("thread_message");
		expect(operatorItems).toHaveLength(0);
	});

	it("draws no row for PrismaLens's own line, and still draws the answer to it", () => {
		const at = (seq: number) => ({
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq,
			label: null,
			ts: `2026-08-22T14:30:0${seq}Z`,
		});
		const said = { mode: "queue", delivered: true } as const;
		const events = [
			{ kind: "operator_message", ...at(1), ...said, text: "Check the docs" },
			{
				kind: "operator_message",
				...at(2),
				...said,
				text: "Answer the message above.",
				origin: { kind: "system" },
				hidden: true,
			},
			{ kind: "agent_step", ...at(3), text: "They are fine", toolCalls: [] },
		] as unknown as CanonicalEvent[];
		const drawn = JSON.stringify(deriveTranscript(events));

		expect(drawn).toContain("Check the docs");
		expect(drawn).toContain("They are fine");
		expect(drawn).not.toContain("Answer the message above.");
	});

	it("without thread_message the operator_message item is drawn (#1024)", () => {
		const opMsg: CanonicalEvent = {
			kind: "operator_message",
			messageId: "m1",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 2,
			label: null,
			ts: "2026-08-22T14:30:01Z",
			text: "Operator says hello",
			mode: "now",
			delivered: true,
		};

		const items = deriveTranscript([opMsg], { nodes: () => true });
		const operatorItems = items.filter((i) => i.kind === "operator");
		expect(operatorItems).toHaveLength(1);
		expect(operatorItems[0]?.text).toBe("Operator says hello");
	});
});

describe("queuedMessages folds edits and withdrawals (#1024)", () => {
	const at = (seq: number) => ({
		seq,
		ts: `2026-11-11T10:00:0${seq}.000Z`,
		branchId: "run",
	});
	const A = "11111111-1111-4111-8111-111111111111";
	const B = "22222222-2222-4222-8222-222222222222";
	const events = [
		{ ...at(1), kind: "message_queued", messageId: A, text: "first" },
		{ ...at(2), kind: "message_queued", messageId: B, text: "second" },
		{ ...at(3), kind: "message_edited", messageId: A, text: "first, edited" },
		{ ...at(4), kind: "message_withdrawn", messageId: B },
	] as unknown as CanonicalEvent[];

	it("shows an edited message's new text and drops a withdrawn one", () => {
		expect(queuedMessages(events, [])).toEqual([
			{ key: A, messageId: A, text: "first, edited", attachments: [] },
		]);
	});

});

describe("queuedMessages", () => {
	it("names the server's id on a recorded line, and on a just-sent one only once the API answered", () => {
		const queued = queuedMessages(
			[],
			[
				{ id: "local-1", text: "no id yet", mode: "queue", at: "2026-11-11T10:00:00Z" },
				{ id: "local-2", messageId: "srv-2", text: "has id", mode: "queue", at: "2026-11-11T10:00:01Z" },
			],
		);
		expect(queued).toEqual([
			{ key: "local-1", text: "no id yet", attachments: [] },
			{ key: "local-2", messageId: "srv-2", text: "has id", attachments: [] },
		]);
	});

	it("lists a message once when its queued event beats the answer", () => {
		const events = [
			{
				kind: "message_queued",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 1,
				ts: "2026-11-11T10:00:00Z",
				messageId: "srv-1",
				text: "sent once",
			},
		] as unknown as CanonicalEvent[];
		const queued = queuedMessages(events, [
			{ id: "local-1", sentAs: "srv-1", text: "sent once", mode: "queue", at: "2026-11-11T10:00:00Z" },
		]);
		expect(queued.map((m) => m.key)).toEqual(["srv-1"]);
	});
});

describe("deriveTranscript windowed options (#1101)", () => {
	const opMsg = (seq: number, text: string): CanonicalEvent => ({
		kind: "operator_message",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		label: null,
		ts: "2026-08-22T14:30:01Z",
		text,
		mode: "queue",
		delivered: true,
	});

	it("With prior operators and agent text, the window's first message is delivered, never the brief", () => {
		const alone = deriveTranscript([opMsg(10, "Check memory usage")]);
		const windowed = deriveTranscript([opMsg(10, "Check memory usage")], {
			prior: { agent: true, ended: false, operators: 1 },
		});
		expect(alone.map((i) => (i.kind === "operator" ? i.state : i.kind))).toEqual([
			"started",
		]);
		expect(
			windowed.map((i) => (i.kind === "operator" ? i.state : i.kind)),
		).toEqual(["delivered"]);
	});

	it("With atTail: false on a failed run, no end line and no queued message are added after the window", () => {
		const events: CanonicalEvent[] = [
			opMsg(1, "Look at the pool"),
			agentStep("main", 2, "Investigating"),
			{
				kind: "message_queued",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 3,
				ts: "2026-08-22T14:30:03Z",
				messageId: "33333333-3333-4333-8333-333333333333",
				text: "And the cache",
			},
		];
		const run = { id: RUN_ID, status: "failed", live: false, error: "boom" };
		const kinds = (atTail: boolean) =>
			deriveTranscript(events, { run, atTail }).map((i) => i.key);
		expect(kinds(true)).toEqual([
			"main-1",
			"main-2",
			"queued-33333333-3333-4333-8333-333333333333",
			"failed",
		]);
		expect(kinds(false)).toEqual(["main-1", "main-2"]);
	});
});

describe("deriveTranscript: a provider stop is Limited or Blocked, never Failed (#1101)", () => {
	const RESET = "2026-11-13T08:14:00.000Z";
	const ended = {
		id: RUN_ID,
		status: "failed",
		live: false,
		error: null,
		completedAt: "2026-11-13T02:22:00.000Z",
	} as const;

	it("a limited run with no stop event ends on one plain line with its reset", () => {
		const items = deriveTranscript([agentStep("main", 1, "Updated 9 files.")], {
			run: { ...ended, endReason: "limited", resetsAt: RESET },
		});
		const ends = items.filter((i) => i.kind === "end");
		expect(ends).toEqual([
			{
				kind: "end",
				key: "provider-stop",
				tone: "stale",
				text: `Usage limit reached. Resumes ${formatClock(RESET)}`,
			},
		]);
	});

	it("a blocked run ends on Blocked, the state its header and row read, not a failure", () => {
		const items = deriveTranscript([agentStep("main", 1, "Checking.")], {
			run: { ...ended, endReason: "blocked" },
		});
		expect(items.filter((i) => i.kind === "end")).toEqual([
			{
				kind: "end",
				key: "provider-stop",
				tone: "stale",
				text: expect.stringMatching(/^Blocked at /),
			},
		]);
	});

	it("a blocked stop ends the turn that was blocked, and an earlier error keeps its own message", () => {
		const error = (seq: number, message: string): CanonicalEvent => ({
			kind: "error",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq,
			ts: `2026-11-13T02:0${seq}:00.000Z`,
			message,
		});
		const resume: CanonicalEvent = {
			kind: "operator_message",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 3,
			label: null,
			ts: "2026-11-13T02:03:00.000Z",
			text: "Try again",
			mode: "queue",
			delivered: true,
		};
		const items = deriveTranscript(
			[
				agentStep("main", 1, "Checking."),
				error(2, "tool crashed"),
				resume,
				agentStep("main", 4, "Retrying."),
				error(5, "provider refused the request"),
			],
			{ run: { ...ended, endReason: "blocked", error: "provider refused the request" } },
		);
		expect(
			items
				.filter((i) => i.kind === "end")
				.map((i) => [i.key, i.tone, i.text]),
		).toEqual([
			["main-2", "stale", "The agent stopped: tool crashed."],
			["main-5", "stale", `Blocked at ${formatClock(ended.completedAt)}`],
		]);
	});

	it("a limited run whose usage_limit event is recorded adds no end of its own", () => {
		const limit: CanonicalEvent = {
			kind: "usage_limit",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 2,
			ts: "2026-11-13T02:22:00.000Z",
			agent: "Claude Code",
			text: "Claude Code reached its session limit",
			raw: "You've hit your session limit",
		} as CanonicalEvent;
		const items = deriveTranscript([agentStep("main", 1, "Checking."), limit], {
			run: { ...ended, endReason: "limited", resetsAt: RESET },
		});
		expect(items.filter((i) => i.kind === "end")).toEqual([]);
	});

	describe("a stop event says the stop once, for its own turn", () => {
		const at = (seq: number) => `2026-11-13T02:0${seq}:00.000Z`;
		const limit = (seq: number): CanonicalEvent =>
			({
				kind: "usage_limit",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq,
				ts: at(seq),
				agent: "Claude Code",
				text: "Claude Code reached its session limit",
				raw: "You've hit your session limit",
			}) as CanonicalEvent;
		const error = (seq: number, message: string): CanonicalEvent => ({
			kind: "error",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq,
			ts: at(seq),
			message,
		});
		const resume = (seq: number): CanonicalEvent => ({
			kind: "operator_message",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq,
			label: null,
			ts: at(seq),
			text: "Try again",
			mode: "queue",
			delivered: true,
		});
		const ends = (events: CanonicalEvent[], endReason: "limited" | "blocked") =>
			deriveTranscript(events, {
				run: { ...ended, endReason, error: "provider refused the request" },
			})
				.filter((i) => i.kind === "end")
				.map((i) => [i.key, i.tone, i.text]);

		it("a stop event in the same turn as the error adds no end beside it", () => {
			expect(
				ends(
					[
						agentStep("main", 1, "Checking."),
						limit(2),
						error(3, "provider refused the request"),
					],
					"limited",
				),
			).toEqual([]);
		});

		it("an earlier turn's stop event does not hide a later turn's classified failure", () => {
			const failed: CanonicalEvent = {
				...error(5, "429 Too Many Requests"),
				failure: { mode: "rate_limited" },
			} as CanonicalEvent;
			const items = deriveTranscript(
				[
					agentStep("main", 1, "Checking."),
					limit(2),
					resume(3),
					agentStep("main", 4, "Retrying."),
					failed,
				],
				{ run: { id: RUN_ID, status: "completed", live: false } },
			);
			expect(
				items.filter((i) => i.kind === "end").map((i) => [i.key, i.tone, i.text]),
			).toEqual([[
					"main-5",
					"stale",
					"The agent's model provider limited the request rate.",
				]]);
		});

		it("an earlier turn's stop event does not hide the end of a later turn that was blocked", () => {
			expect(
				ends(
					[
						agentStep("main", 1, "Checking."),
						limit(2),
						resume(3),
						agentStep("main", 4, "Retrying."),
						error(5, "provider refused the request"),
					],
					"blocked",
				),
			).toEqual([["main-5", "stale", `Blocked at ${formatClock(ended.completedAt)}`]]);
		});
	});
});

describe("deriveTranscript: an answered question collapses to the choice (#1101)", () => {
	const ask = {
		askId: "ask-1",
		threadId: RUN_ID,
		requiresHost: true,
		source: { kind: "tool", tool: "pl_ask_user", requestId: "r-1" },
		openedAt: "2026-11-13T02:00:00.000Z",
		kind: "question",
		title: "Which region should take the canary first?",
		questions: [
			{
				id: "q1",
				prompt: "Which region should take the canary first?",
				multiSelect: false,
				allowOther: true,
				options: [
					{ id: "a", label: "eu-west-1" },
					{ id: "b", label: "us-east-2" },
				],
			},
		],
	};
	const opened = {
		kind: "ask_opened",
		ask,
		runId: RUN_ID,
		branchId: "asks",
		path: [],
		seq: 2,
		ts: "2026-11-13T02:00:00.000Z",
	} as unknown as CanonicalEvent;
	const closed = (answers: Record<string, unknown>): CanonicalEvent =>
		({
			kind: "ask_closed",
			askId: "ask-1",
			outcome: "answered",
			answer: { kind: "question", answers },
			runId: RUN_ID,
			branchId: "asks",
			path: [],
			seq: 3,
			ts: "2026-11-13T02:05:00.000Z",
		}) as unknown as CanonicalEvent;

	it("names the picked label", () => {
		const items = deriveTranscript(
			[agentStep("main", 1, "Asking."), opened, closed({ q1: { options: ["b"] } })],
			{ run: { id: RUN_ID, status: "completed", live: false } },
		);
		expect(items.filter((i) => i.kind === "choice")).toEqual([
			{
				kind: "choice",
				key: expect.any(String),
				choice: "us-east-2",
			},
		]);
	});

	it("repeats the person's own words exactly, and marks them as theirs", () => {
		const items = deriveTranscript(
			[
				agentStep("main", 1, "Asking."),
				opened,
				closed({ q1: { options: ["a"], other: "ap-south-1 later" } }),
			],
			{ run: { id: RUN_ID, status: "running", live: true } },
		);
		const choice = items.find((i) => i.kind === "choice");
		expect(choice).toEqual({
			kind: "choice",
			key: expect.any(String),
			choice: "eu-west-1, ap-south-1 later",
			own: true,
		});
	});

	it.each([
		["question", "You skipped: Which region should take the canary first?"],
		["input", "You declined: Which region should take the canary first?"],
	])("says a %s the person closed without an answer", (kind, text) => {
		const items = deriveTranscript(
			[
				agentStep("main", 1, "Asking."),
				{ ...opened, ask: { ...ask, kind } } as unknown as CanonicalEvent,
				{
					...closed({}),
					outcome: "declined",
					answer: { kind: "decline" },
				} as unknown as CanonicalEvent,
			],
			{ run: { id: RUN_ID, status: "running", live: true } },
		);
		expect(items.flatMap((i) => (i.kind === "line" ? [i.text] : []))).toEqual([
			text,
		]);
	});
});

describe("deriveTranscript: a set-aside turn leaves no mark in the transcript (#1334 L3-03)", () => {
	const aside: CanonicalEvent = {
		kind: "turn_set_aside",
		runId: RUN_ID,
		branchId: "run",
		path: [],
		seq: 3,
		label: null,
		ts: "2026-08-22T00:05:00Z",
		fromSeq: 1,
		throughSeq: 2,
		turnId: "turn-9",
	};
	const live = { run: { id: RUN_ID, status: "running", live: true } } as const;

	it("shows exactly the items it shows without the event, the refused turn's words kept", () => {
		const turn = [agentStep("run", 1, "Refused turn words."), agentStep("run", 2, "More of it.")];

		const withMarker = deriveTranscript([...turn, aside]);

		expect(withMarker).toEqual(deriveTranscript(turn));
		expect(JSON.stringify(withMarker)).not.toContain("turn_set_aside");
		expect(JSON.stringify(withMarker)).toContain("Refused turn words.");
	});

	it("is a hidden event: the thinking line of a live run counts from the last visible event, not from the marker", () => {
		const last = agentStep("run", 2, "More of it.");

		const items = deriveTranscript([agentStep("run", 1, "Refused turn words."), last, aside], live);

		expect(items.at(-1)).toEqual({ kind: "thinking", key: "thinking", since: last.ts });
	});
});

describe("deriveTranscript: a quiet session and what the agent got (#1166)", () => {
	const at = (seq: number) => ({
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq,
		label: null,
		ts: `2026-11-17T10:00:${String(seq).padStart(2, "0")}.000Z`,
	});
	const opening = (o: Record<string, unknown>) => ({
		how: "new",
		cause: "first",
		harness: "claude-code",
		model: "opus",
		...o,
	});
	const via = (extra: Record<string, unknown> = {}) => ({
		harness: "claude-code",
		model: "opus",
		accessLevel: null,
		...extra,
	});
	const message = (seq: number, text: string, extra: Record<string, unknown> = {}) =>
		({
			kind: "operator_message",
			...at(seq),
			text,
			mode: "queue",
			delivered: true,
			...extra,
		}) as CanonicalEvent;
	const input = (seq: number, inputId: string, attempt = 1, chars = 2040) =>
		({
			kind: "turn_input",
			...at(seq),
			inputId,
			attempt,
			chars,
			partKinds: ["text"],
		}) as CanonicalEvent;
	const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
	const ref = (inputId: string, attempt = 1) => ({
		runId: RUN_ID,
		inputId,
		attempt,
		chars: 2040,
		recorded: true,
	});

	it("draws no divider and no input item for a first start then a plain reload, and hands each message its own input", () => {
		const items = deriveTranscript([
			message(1, "Read the deploy note", { via: via({ session: opening({}) }) }),
			input(2, A),
			agentStep("main", 3, "Read it."),
			message(4, "And the rollback?", {
				resumed: [],
				via: via({ session: opening({ how: "load", cause: "follow_up", replayed: 4 }) }),
			}),
			input(5, B),
		]);
		expect(items.filter((i) => i.kind === "divider")).toEqual([]);
		expect(items.filter((i) => i.kind === "input")).toEqual([]);
		const operators = items.filter((i) => i.kind === "operator");
		expect(operators.map((o) => [o.text, o.inputs])).toEqual([
			["Read the deploy note", [ref(A)]],
			["And the rollback?", [ref(B)]],
		]);
	});

	it("appends a retry's second attempt to the same message", () => {
		const items = deriveTranscript([message(1, "Retry me"), input(2, A, 1), input(3, B, 2)]);
		const operators = items.filter((i) => i.kind === "operator");
		expect(operators).toHaveLength(1);
		expect(operators[0]?.inputs).toEqual([ref(A, 1), ref(B, 2)]);
		expect(items.filter((i) => i.kind === "input")).toEqual([]);
	});

	it("keeps a later turn's first prompt apart from the message before it", () => {
		const items = deriveTranscript([
			message(1, "Read the deploy note"),
			input(2, A, 1),
			agentStep("main", 3, "Read it."),
			input(4, B, 1),
		]);
		const operators = items.filter((i) => i.kind === "operator");
		expect(operators.map((o) => o.inputs)).toEqual([[ref(A)]]);
		expect(items.filter((i) => i.kind === "input").map((i) => i.inputs)).toEqual([[ref(B)]]);
	});

	it("hands a carried message's input to its received row when that row is recorded after it", () => {
		const messageId = "22222222-2222-4222-8222-222222222222";
		const text = "[Message from Checkout 502s (/threads/peer)] Pool is saturated";
		const items = deriveTranscript(
			[
				message(1, text, { messageId }),
				input(2, A),
				{
					kind: "thread_message",
					...at(3),
					messageId,
					direction: "received",
					peerId: "peer",
					peerLink: "/threads/peer",
					peerTitle: "Checkout 502s",
					mode: "queue",
					text: "Pool is saturated",
				} as CanonicalEvent,
			],
			{ nodes: () => true, prior: { agent: true, ended: false, operators: 1 } },
		);
		const nodes = items.filter((i) => i.kind === "node");
		expect(nodes.map((n) => [n.event.kind, n.inputs])).toEqual([["thread_message", [ref(A)]]]);
		expect(items.filter((i) => i.kind === "input")).toEqual([]);
	});

	it("hands a received thread message its input, and draws no operator row for it", () => {
		const messageId = "11111111-1111-4111-8111-111111111111";
		const items = deriveTranscript(
			[
				{
					kind: "thread_message",
					...at(1),
					messageId,
					direction: "received",
					peerId: "peer",
					peerLink: "/threads/peer",
					peerTitle: "Checkout 502s",
					mode: "queue",
					text: "Pool is saturated",
				} as CanonicalEvent,
				message(2, "[Message from Checkout 502s (/threads/peer)] Pool is saturated", { messageId }),
				input(3, A),
			],
			{ nodes: () => true },
		);
		const nodes = items.filter((i) => i.kind === "node");
		expect(nodes).toHaveLength(1);
		expect(nodes[0]?.inputs).toEqual([ref(A)]);
		expect(items.filter((i) => i.kind === "operator")).toEqual([]);
	});

	it("hands a restart's message its input, with a session only when the restart opened an unusual one", () => {
		const restart = { stoppedAt: "2026-11-17T09:00:00.000Z", resumedAt: "2026-11-17T09:05:00.000Z", by: "auto" };
		const reload = deriveTranscript([
			message(1, "Continue", {
				via: via({ restart, session: opening({ how: "load", cause: "follow_up" }) }),
			}),
			input(2, A),
		]).filter((i) => i.kind === "operator");
		expect(reload).toHaveLength(1);
		expect(reload[0]?.inputs).toEqual([ref(A)]);
		expect("session" in (reload[0] as object)).toBe(false);

		const handoff = deriveTranscript([
			message(1, "Continue", {
				via: via({
					restart,
					session: opening({ how: "handoff", cause: "follow_up", from: "opencode", carried: "the report" }),
				}),
			}),
			input(2, A),
		]).filter((i) => i.kind === "operator");
		expect(handoff[0]?.inputs).toEqual([ref(A)]);
		expect(handoff[0]?.session).toBe("New session · claude-code · opus · handed off from opencode. It got the report.");
	});

	it("keeps one input item for a turn no message started", () => {
		const items = deriveTranscript([
			{ kind: "session_opened", ...at(1), ...opening({ how: "load", cause: "wake" }), carrier: "event" } as CanonicalEvent,
			input(2, A),
		]);
		expect(items.filter((i) => i.kind === "divider")).toEqual([]);
		expect(items.filter((i) => i.kind === "operator")).toEqual([]);
		const inputs = items.filter((i) => i.kind === "input");
		expect(inputs).toEqual([{ kind: "input", key: "main-2", inputs: [ref(A)] }]);
	});

	it("draws nothing for an input whose message is on a page not loaded yet", () => {
		const events = [input(7, A)];
		expect(
			deriveTranscript(events, { prior: { agent: true, ended: false, operators: 1 } }).map((i) => i.kind),
		).toEqual(["empty"]);
		expect(deriveTranscript(events).map((i) => i.kind)).toEqual(["input"]);
	});

	it("points a handoff's divider at the message that follows it", () => {
		const items = deriveTranscript([
			message(1, "First"),
			input(2, A),
			agentStep("main", 3, "Done."),
			message(4, "Switch", {
				resumed: [],
				via: via({
					harness: "opencode",
					session: opening({ how: "handoff", cause: "follow_up", harness: "opencode", model: null, from: "claude-code", carried: "the report" }),
				}),
			}),
			input(5, B),
		]);
		const dividers = items.filter((i) => i.kind === "divider");
		expect(dividers).toHaveLength(1);
		expect(dividers[0]?.text).toBe("New session · opencode · handed off from claude-code. It got the report.");
		expect(dividers[0]?.input).toBe("main-4");
		expect(items.find((i) => i.kind === "operator" && i.key === "main-4")?.kind).toBe("operator");
	});

	it("points a handoff's divider at a restart's message when that message carries the input", () => {
		const items = deriveTranscript([
			{
				kind: "session_opened",
				...at(1),
				...opening({ how: "handoff", cause: "follow_up", from: "opencode", carried: "the report" }),
				carrier: "event",
			} as CanonicalEvent,
			message(2, "Continue", {
				via: via({ restart: { stoppedAt: "2026-11-17T09:00:00.000Z", resumedAt: "2026-11-17T09:05:00.000Z", by: "auto" } }),
			}),
			input(3, A),
		]);
		const dividers = items.filter((i) => i.kind === "divider");
		expect(dividers.map((d) => [d.key, d.input])).toEqual([["main-1", "main-2"]]);
		expect(items.find((i) => i.kind === "operator")?.inputs).toEqual([ref(A)]);
	});

	it("carries the code a quiet reopened message continued at, and no code when the reopening is not quiet", () => {
		const resumed = [{ name: "app", head: "1a2b3c4d5e6f" }];
		const quiet = deriveTranscript([
			message(1, "More", { resumed, via: via({ session: opening({ how: "resume", cause: "follow_up" }) }) }),
		]).filter((i) => i.kind === "operator");
		expect(quiet[0]?.code).toBe("1a2b3c4");
		const switched = deriveTranscript([
			message(1, "More", { resumed, via: via({ session: opening({ how: "load", cause: "follow_up", modelFrom: "sonnet" }) }) }),
		]);
		expect(switched.find((i) => i.kind === "operator" && "code" in i)).toBeUndefined();
		expect(switched.find((i) => i.kind === "divider")?.text).toBe("Switched from sonnet to opus");
	});
});

describe("deriveTranscript: a run that failed in a later turn", () => {
	const time = (minute: number) => `2026-11-13T02:0${minute}:00.000Z`;
	const followUp: CanonicalEvent = {
		kind: "operator_message",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq: 2,
		label: null,
		ts: time(3),
		text: "Try again",
		mode: "queue",
		delivered: true,
		resumed: [{ name: "repo", head: "1234567" }],
	};
	const drawn = (completedAt: string, endReason: "blocked" | undefined) =>
		deriveTranscript(
			[
				agentStep("main", 1, "First answer."),
				followUp,
				agentStep("main", 3, "Second answer."),
			],
			{
				run: {
					id: RUN_ID,
					status: "failed",
					live: false,
					error: "tool crashed",
					endReason,
					completedAt,
				},
			},
		).map((i) =>
			i.kind === "end"
				? `end ${i.tone}: ${i.text}`
				: i.kind === "prose" || i.kind === "operator"
					? i.text
					: `${i.kind}: ${"text" in i ? i.text : ""}`,
		);

	const resumed = "divider: Resumed in the same session, code at 1234567";
	const blocked = (at: string): string => `end stale: Blocked at ${formatClock(at)}`;

	it.each([
		["a plain failure", undefined, (): string => "end failed: Failed: tool crashed"],
		["a provider stop", "blocked" as const, (): string => blocked(time(5))],
	])(
		"draws nothing of %s before the follow-up and says it once after the last turn",
		(_case, endReason, line) => {
			expect(drawn(time(5), endReason)).toEqual([
				"First answer.",
				resumed,
				"Try again",
				"Second answer.",
				line(),
			]);
		},
	);

	it.each([
		["a plain failure", undefined, (): string => "end failed: Failed: tool crashed"],
		["a provider stop", "blocked" as const, (): string => blocked(time(2))],
	])(
		"puts %s that came before the follow-up in front of it, once",
		(_case, endReason, line) => {
			expect(drawn(time(2), endReason)).toEqual([
				"First answer.",
				line(),
				resumed,
				"Try again",
				"Second answer.",
			]);
		},
	);
});

describe("deriveTranscript: a follow-up PrismaLens tries again", () => {
	const at = (seq: number) => ({
		runId: RUN_ID,
		branchId: "run",
		path: [],
		seq,
		label: null,
		ts: `2026-08-22T00:00:${String(seq).padStart(2, "0")}Z`,
	});
	const said = (seq: number, text: string, delivered: boolean) =>
		({
			kind: "operator_message",
			...at(seq),
			text,
			mode: "queue",
			delivered,
			origin: { kind: "person" },
		}) as CanonicalEvent;
	const failed = (seq: number, message: string) =>
		({ kind: "error", ...at(seq), message }) as CanonicalEvent;
	const answered = (seq: number) => [
		agentStep("run", seq, "Done."),
		{ kind: "branch_done", ...at(seq + 1), reason: "submitted", summary: null } as CanonicalEvent,
	];
	/** A turn that was answered, before the follow-up under test. */
	const earlier = [said(1, "hello", true), ...answered(2)];

	/** The message rows and error lines after the earlier turn, in order. */
	const shown = (events: CanonicalEvent[]) =>
		deriveTranscript([...earlier, ...events], {
			run: { status: "failed", live: false, error: null },
		})
			.flatMap((i) =>
				i.kind === "operator"
					? [[i.text, i.state]]
					: i.kind === "end" && /exit \d/.test(i.text)
						? [["error", /exit \d/.exec(i.text)?.[0]]]
						: [],
			)
			.slice(1);

	it("shows one not-delivered row at the last of four attempts, and every error line", () => {
		const attempts = [1, 2, 3, 4].flatMap((n) => [
			said(n * 2 + 2, "go", false),
			failed(n * 2 + 3, `exit ${n}`),
		]);
		expect(shown(attempts)).toEqual([
			["error", "exit 1"],
			["error", "exit 2"],
			["error", "exit 3"],
			["go", "not_delivered"],
			["error", "exit 4"],
		]);
	});

	it("shows one answered row once a later attempt is delivered and answered", () => {
		expect(
			shown([
				said(4, "go", false),
				failed(5, "exit 1"),
				said(6, "go", false),
				failed(7, "exit 2"),
				said(8, "go", true),
				...answered(9),
			]),
		).toEqual([
			["error", "exit 1"],
			["error", "exit 2"],
			["go", "answered"],
		]);
	});

	it("keeps two undelivered messages that say different things", () => {
		expect(
			shown([
				said(4, "go", false),
				failed(5, "exit 1"),
				said(6, "stop", false),
				failed(7, "exit 2"),
			]),
		).toEqual([
			["go", "not_delivered"],
			["error", "exit 1"],
			["stop", "not_delivered"],
			["error", "exit 2"],
		]);
	});

	it.each([
		["delivered", true],
		["not delivered", false],
	])("keeps both rows when the first was delivered and the same text is then %s", (_case, second) => {
		expect(
			shown([said(4, "go", true), ...answered(5), said(7, "go", second)]),
		).toEqual([
			["go", "answered"],
			["go", second ? "delivered" : "not_delivered"],
		]);
	});

	it("still shows a first message that failed to start and was sent again once, as started", () => {
		const events = [said(1, "go", false), failed(2, "exit 1"), said(3, "go", true)];
		expect(
			deriveTranscript(events).flatMap((i) =>
				i.kind === "operator" ? [[i.text, i.state]] : [],
			),
		).toEqual([["go", "started"]]);
	});
});

describe("deriveTranscript: a schedule's message tried many times before the agent got it", () => {
	const RUN = "00000000-0000-4000-8000-000000000001";
	const EXITED = "harness exited early (code=1 signal=null)";
	const SIGNED_OUT = "Claude Code needs a sign-in";
	const GAVE_UP =
		"The agent exited while opening its session 4 times, so PrismaLens stopped trying.";
	const at = (seq: number) => ({
		runId: RUN,
		branchId: "run",
		path: [],
		seq,
		label: null,
		ts: `2026-08-22T00:00:${String(seq).padStart(2, "0")}Z`,
	});
	const said = (seq: number, delivered: boolean) => ({
		kind: "operator_message",
		...at(seq),
		text: "Check the queue",
		mode: "queue",
		delivered,
		origin: { kind: "schedule", id: "s-1", name: "Retry", link: "/schedules/s-1" },
	});
	const tools = (seq: number) => ({
		kind: "harness_tools",
		...at(seq),
		server: "prismalens",
		turn: "first",
		connected: false,
		calls: [],
	});
	/** Each try as a real run stores it: the message, the tools it was offered, the failure. */
	const tries = (reasons: string[]) =>
		reasons.flatMap((message, n) => [
			said(n * 3, false),
			tools(n * 3 + 1),
			{ kind: "error", ...at(n * 3 + 2), message },
		]);
	const shown = (events: object[], status: "failed" | "completed") =>
		deriveTranscript(
			events.map((e) => CanonicalEventSchema.parse(e)),
			{
				run: {
					id: RUN,
					status,
					live: false,
					error: status === "failed" ? GAVE_UP : null,
				},
			},
		).map((i) => ({
			kind: i.kind,
			text: "text" in i ? i.text : null,
			state: "state" in i ? i.state : null,
		}));

	const message = (state: string) => ({ kind: "operator", text: "Check the queue", state });
	const line = (kind: string, text: string) => ({ kind, text, state: null });
	const stopped = (reason: string) => line("end", `The agent stopped: ${reason}.`);
	const retry = (reason: string) => line("end", `The agent stopped: ${reason}. Reply to try again.`);

	it("shows eight failed tries over two due times as the message once and the reason once", () => {
		expect(shown(tries(Array(8).fill(EXITED)), "failed")).toEqual([
			message("not_delivered"),
			retry(EXITED),
		]);
	});

	it("shows the message once, answered, when a try after eight failed ones is delivered", () => {
		expect(
			shown(
				[
					...tries(Array(8).fill(EXITED)),
					{ kind: "session_opened", ...at(24), how: "new", cause: "first", harness: "claude-code", model: null, sharedSet: { revision: "", servers: [] }, carrier: "message" },
					said(25, true),
					{ kind: "turn_input", ...at(26), inputId: "00000000-0000-4000-8000-000000000002", attempt: 1, chars: 15, partKinds: ["text"] },
					{ ...agentStep("run", 27, "The queue is empty."), runId: RUN },
					tools(28),
					{ kind: "branch_done", ...at(29), reason: "submitted", summary: null },
				],
				"completed",
			),
		).toEqual([stopped(EXITED), message("started"), line("prose", "The queue is empty.")]);
	});

	it("shows each reason again when it differs from the one before it", () => {
		expect(
			shown(tries([EXITED, EXITED, SIGNED_OUT, SIGNED_OUT, EXITED, EXITED]), "failed"),
		).toEqual([stopped(EXITED), stopped(SIGNED_OUT), message("not_delivered"), retry(EXITED)]);
	});
});

describe("deriveTranscript: a follow-up a quit cut off and the next start delivered", () => {
	const T = "reply with the single word READY again";

	/** The kinds a quit and the next start were seen to store, each a valid event. */
	function stored(steps: Array<Record<string, unknown>>): CanonicalEvent[] {
		return steps.map((step, n) =>
			CanonicalEventSchema.parse({
				runId: "11111111-1111-4111-8111-111111111111",
				branchId: "run",
				path: [],
				seq: n + 1,
				ts: new Date(Date.UTC(2026, 7, 22, 0, 0, n)).toISOString(),
				...step,
			}),
		);
	}
	const said = (text: string, delivered: boolean, more: Record<string, unknown> = {}) => ({
		kind: "operator_message",
		text,
		mode: "queue",
		delivered,
		origin: { kind: "person" },
		...more,
	});
	const resumed = (text: string) => said(text, true, { resumed: [], followUp: "chat" });
	const input = { kind: "turn_input", inputId: "22222222-2222-4222-8222-222222222222", attempt: 1, chars: 13, partKinds: [] };
	const thought = { kind: "thought", text: "Short answer." };
	const step = { kind: "agent_step", text: "READY", toolCalls: [] };
	const usage = { kind: "turn_usage", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
	const tools = { kind: "harness_tools", server: "prismalens", turn: "follow-up", connected: true, calls: [] };
	const done = { kind: "branch_done", reason: "submitted" };
	const interrupted = { kind: "run_interrupted", reason: "restart" };
	const config = { kind: "session_config", option: "model", value: "test/model", accepted: true };
	const opened = { kind: "session_opened", harness: "claude-code", how: "load", carrier: "event", cause: "follow_up", model: "test/model" };
	const error = (message: string) => ({ kind: "error", message });

	const answered = [input, thought, step, usage, tools, done];
	/** The turn before the quit, answered. */
	const first = [said("reply with the single word READY", true), ...answered];
	/** The follow-up the quit caught before its prompt. */
	const cut = [said(T, false), tools];
	const secondTry = [config, opened, resumed(T)];

	/** Each message row after the first turn's, with its state. */
	const rows = (steps: Array<Record<string, unknown>>) =>
		deriveTranscript(stored([...first, ...steps]), {
			run: { status: "completed", live: false, error: null },
		})
			.flatMap((i) => (i.kind === "operator" ? [[i.text, i.state]] : []))
			.slice(1);

	it.each([
		["quit2", [...cut, interrupted, ...secondTry, ...answered], "asked"],
		[
			"quit6",
			[
				...cut,
				interrupted,
				...cut,
				error("harness exited early (code=1 signal=null)"),
				...secondTry,
				input,
				step,
				done,
			],
			"asked",
		],
		[
			"quit2b",
			[...cut, interrupted, ...secondTry, input, tools, error("Internal error: EPROTO"), interrupted],
			"asked",
		],
	])("shows the message once, with the last try's state: %s", (_case, steps, state) => {
		expect(rows(steps)).toEqual([[T, state]]);
	});

	it("shows a message cut off and not resumed once, as not delivered", () => {
		expect(rows([...cut, interrupted])).toEqual([[T, "not_delivered"]]);
	});

	it("keeps both rows when another message is sent after the quit", () => {
		expect(rows([...cut, interrupted, config, opened, resumed("something else"), ...answered])).toEqual([
			[T, "not_delivered"],
			["something else", "asked"],
		]);
	});

	it("keeps both rows when a delivered message is cut off and the same words are sent again", () => {
		expect(rows([resumed(T), input, tools, interrupted, ...secondTry, ...answered])).toEqual([
			[T, "asked"],
			[T, "asked"],
		]);
	});
});

describe("a run PrismaLens did not resume after two stops", () => {
	const reason =
		"Not resumed: PrismaLens stopped again within 2 minutes of resuming runs, so it resumed none this time.";
	const at = (n: number) => new Date(Date.UTC(2026, 7, 22, 0, n)).toISOString();
	const person = (text: string, delivered: boolean) => ({
		kind: "operator_message",
		text,
		mode: "queue",
		delivered,
		origin: { kind: "person" },
	});
	const config = { kind: "session_config", option: "model", value: "test/model", accepted: true };
	const opened = { kind: "session_opened", harness: "opencode", how: "load", carrier: "event", cause: "follow_up", model: "test/model" };
	const input = { kind: "turn_input", inputId: "22222222-2222-4222-8222-222222222222", attempt: 1, chars: 5, partKinds: [] };
	const usage = { kind: "turn_usage", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
	const tools = { kind: "harness_tools", server: "prismalens", turn: "first", connected: true, calls: [] };
	const interrupted = { kind: "run_interrupted", reason: "restart" };
	const events = [
		config,
		opened,
		person("READY", true),
		input,
		usage,
		tools,
		interrupted,
		config,
		opened,
		{
			...person("Continue where you stopped.", true),
			origin: { kind: "system" },
			resumed: [],
			followUp: "chat",
			via: {
				harness: "opencode",
				model: "test/model",
				accessLevel: "supervised",
				restart: { stoppedAt: at(6), resumedAt: at(8), by: "auto" },
			},
		},
		input,
		{ kind: "message_queued", messageId: "33333333-3333-4333-8333-333333333333", text: "and then?", origin: { kind: "person" } },
		usage,
		person("and then?", false),
		tools,
		interrupted,
		// The server writes the marker and this error in one pass.
		{ kind: "error", message: `PrismaLens stopped before the follow-up finished. ${reason}`, ts: at(15) },
	].map((step, n) =>
		CanonicalEventSchema.parse({
			runId: "11111111-1111-4111-8111-111111111111",
			branchId: "run",
			path: [],
			seq: n + 1,
			ts: at(n),
			...step,
		}),
	);
	const items = (from = events) =>
		deriveTranscript(from, {
			run: {
				status: "failed",
				live: false,
				error: reason,
				endReason: "interrupted",
				completedAt: null,
				lastTurnOutcome: "error",
				cut: { cause: "restart" },
			},
			nodes: (kind) => kind === "run_interrupted",
		});

	it("shows no failed end and nothing that says it was not resumed", () => {
		expect(items().filter((i) => i.kind === "end" && i.tone === "failed")).toEqual([]);
		expect(items().filter((i) => JSON.stringify(i).includes("Not resumed"))).toEqual([]);
	});

	it("never says that the agent stopped: PrismaLens did", () => {
		expect(items().filter((i) => i.kind === "end")).toEqual([]);
	});

	it("adds no end and no Reply to try again when the stop gives no reason", () => {
		const held = events.map((e) =>
			e.kind === "error" ? { ...e, message: "PrismaLens stopped before the follow-up finished." } : e,
		);
		expect(items(held).filter((i) => i.kind === "end")).toEqual([]);
		expect(items(held).filter((i) => JSON.stringify(i).includes("Reply to try again"))).toEqual([]);
	});

	it("keeps the one divider, which says when PrismaLens stopped the second time", () => {
		const [first, second] = [6, 15].map((n) => formatDayClock(at(n), Date.now()));
		expect(second).not.toBe(first);
		expect(items().filter((i) => i.key === "interrupted-at")).toEqual([
			{
				kind: "divider",
				key: "interrupted-at",
				text: `PrismaLens stopped at ${second}`,
				separator: true,
			},
		]);
	});
});

describe("a thread's message that was never read", () => {
	const PEER = "cccccccc-0000-4000-8000-000000000003";
	const from = { id: PEER, name: "Alpha", link: `/threads/${PEER}` };
	const base = { runId: RUN_ID, branchId: "main", path: [] };
	const events = (state: "waiting" | "failed") =>
		[
			{
				...base,
				kind: "message_inbound",
				seq: 1,
				ts: "2026-11-12T00:00:01Z",
				messageId: "m-1",
				source: "thread",
				state,
				arrivedAt: "2026-11-12T00:00:01Z",
				from,
				text: "check the pool",
				line: state === "failed" ? "Not delivered" : "Waiting",
				...(state === "failed" ? { cause: "refused" } : {}),
			},
			{
				...base,
				kind: "thread_message",
				seq: 2,
				ts: "2026-11-12T00:00:02Z",
				direction: "received",
				mode: "queue",
				messageId: "m-1",
				peerId: PEER,
				peerTitle: from.name,
				peerLink: from.link,
				text: "check the pool",
			},
		] as unknown as CanonicalEvent[];

	it.each(["waiting", "failed"] as const)(
		"is one arrival row and no card while %s",
		(state) => {
			expect(
				deriveTranscript(events(state), { nodes: () => true }).map((i) => [
					i.kind,
					i.key,
				]),
			).toEqual([["inbound", "inbound-m-1"]]);
		},
	);

	it("leaves the cut turn's line where the turn was cut", () => {
		const items = deriveTranscript(
			[
				...events("waiting"),
				{
					...base,
					kind: "error",
					seq: 3,
					ts: "2026-11-12T00:00:03Z",
					message: "The app closed",
				},
				{
					...base,
					kind: "agent_step",
					seq: 4,
					ts: "2026-11-12T00:00:04Z",
					text: "Late words",
					toolCalls: [],
				},
			] as unknown as CanonicalEvent[],
			{
				nodes: () => true,
				run: {
					id: RUN_ID,
					status: "failed",
					live: false,
					stopRequested: false,
					error: "The app closed",
					completedAt: "2026-11-12T00:00:03Z",
					endReason: "interrupted",
				},
			},
		);
		expect(items.map((i) => [i.kind, i.key])).toEqual([
			["inbound", "inbound-m-1"],
			["divider", "interrupted-at"],
			["prose", "main-4"],
		]);
	});

	it("is its card, where the agent read it, once it was read", () => {
		const items = deriveTranscript(
			[
				...events("waiting"),
				{
					...base,
					kind: "agent_step",
					seq: 3,
					ts: "2026-11-12T00:00:03Z",
					text: "First answer",
					toolCalls: [],
				},
				{
					...base,
					kind: "operator_message",
					seq: 4,
					ts: "2026-11-12T00:00:04Z",
					messageId: "m-1",
					text: "check the pool",
					mode: "queue",
					delivered: true,
					origin: { kind: "thread", ...from },
				},
			] as unknown as CanonicalEvent[],
			{ nodes: () => true },
		);
		expect(
			items.map((i) =>
				i.kind === "node" && i.event.kind === "thread_message"
					? ["card", i.event.messageId]
					: [i.kind],
			),
		).toEqual([["prose"], ["card", "m-1"]]);
	});
});

describe("a limit's first resume", () => {
	const base = (seq: number) => ({
		runId: "run-1",
		branchId: "main",
		path: [],
		seq,
		ts: `2026-01-05T10:0${seq}:00.000Z`,
	});
	const at = "2026-01-05T15:45:00.000Z";
	const limit = { ...base(1), kind: "usage_limit", agent: "Codex" };
	const nodes = (extra: object) =>
		deriveTranscript(
			[
				limit,
				{ ...base(2), kind: "resume_scheduled", wakeKind: "limit", at, ...extra },
			] as unknown as CanonicalEvent[],
			{ nodes: (kind) => kind === "usage_limit" || kind === "resume_scheduled" },
		).flatMap((i) =>
			i.kind === "node"
				? [[i.event.kind, "resetsAt" in i.event ? i.event.resetsAt : undefined]]
				: [],
		);

	it("gives the limit its time when the provider named it", () => {
		expect(nodes({})).toEqual([["usage_limit", at]]);
	});

	it.each([
		["our next try", { noReset: true }],
		["an old record's next try", { nextTry: { n: 2, of: 7 } }],
	])("stays its own line, with no reset on the limit, for %s", (_case, extra) => {
		expect(nodes(extra)).toEqual([
			["usage_limit", undefined],
			["resume_scheduled", undefined],
		]);
	});
});

describe("deriveTranscript: a follow-up cut off after an earlier turn failed (#1334 L3)", () => {
	const at = (n: number) => new Date(Date.UTC(2026, 7, 22, 0, n)).toISOString();
	const person = (text: string) => ({
		kind: "operator_message",
		text,
		mode: "queue",
		delivered: true,
		origin: { kind: "person" },
	});
	const events = [
		person("Check the queue"),
		{ kind: "error", message: "boom" },
		person("Try again"),
		{ kind: "run_interrupted", reason: "restart" },
	].map((step, n) =>
		CanonicalEventSchema.parse({
			runId: "11111111-1111-4111-8111-111111111111",
			branchId: "run",
			path: [],
			seq: n + 1,
			ts: at(n + 1),
			...step,
		}),
	);

	it("keeps the earlier turn's failure and says once when the follow-up was cut", () => {
		const items = deriveTranscript(events, {
			run: {
				status: "failed",
				live: false,
				error: "boom",
				endReason: "interrupted",
				completedAt: at(9),
				cut: { cause: "restart" },
			},
		});
		expect(
			items.map((i) =>
				i.kind === "operator" || i.kind === "end" || i.kind === "divider"
					? [i.kind, i.text]
					: [i.kind],
			),
		).toEqual([
			["operator", "Check the queue"],
			["end", "The agent stopped: boom."],
			["operator", "Try again"],
			["divider", `PrismaLens stopped at ${formatDayClock(at(4), Date.now())}`],
		]);
	});
});
