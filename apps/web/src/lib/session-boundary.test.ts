// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, SessionOpening } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { itemEventKey } from "@/components/thread/WindowedTranscript";
import { deriveTranscript } from "./thread-events";
import { sessionLine, sessionNotice } from "./session-boundary";

const names = {
	agent: (id: string) => ({ "claude-code": "Claude Code", opencode: "OpenCode" })[id] ?? id,
	model: (id: string) => ({ opus: "Opus 5.5", sonnet: "Sonnet 5.5" })[id] ?? id,
};
const open = (o: Partial<SessionOpening>): SessionOpening => ({
	how: "new",
	cause: "first",
	harness: "claude-code",
	model: "opus",
	...o,
});

describe("sessionLine (#1166)", () => {
	it("says how each session continued, with its cause", () => {
		expect(sessionLine(open({}), names)).toBe("New session · Claude Code · Opus 5.5 · started");
		expect(sessionLine(open({ how: "resume", cause: "follow_up" }), names)).toBe(
			"Same session · Claude Code · Opus 5.5 · resumed",
		);
		expect(
			sessionLine(open({ how: "load", cause: "limit", replayed: 2, replay: "dedupe" }), names, "1a2b3c4"),
		).toBe(
			"Same session · Claude Code · Opus 5.5 · reloaded, 2 earlier updates replayed and dropped, code at 1a2b3c4 · after the usage limit reset",
		);
		expect(sessionLine(open({ how: "load", replayed: 0, modelFrom: "sonnet", cause: "wake" }), names)).toBe(
			"Same session · Claude Code · Opus 5.5 · reloaded · switched from Sonnet 5.5; a new model may not reuse the cached context · woken by a scheduled wake",
		);
		expect(
			sessionLine(open({ how: "handoff", harness: "opencode", model: null, from: "claude-code", carried: "the report" }), names),
		).toBe("New session · OpenCode · handed off from Claude Code. It got the report.");
		expect(sessionLine(open({ how: "summary", cause: "compact" }), names)).toBe(
			"New session · Claude Code · Opus 5.5 · started fresh with a summary · to compact",
		);
		expect(sessionLine(open({ how: "load_broken", carried: "1 message", cause: "idle_compact" }), names)).toBe(
			"New session · Claude Code · Opus 5.5 · Claude Code can't reload a session reliably, so the conversation was carried over. It got 1 message. · to compact",
		);
	});

	it("says a skip's fork cut back to carry on without the refused message, and a rewind's fork still cut back to the edited message", () => {
		expect(sessionLine(open({ how: "fork", cause: "skip" }), names)).toBe(
			"Same session · Claude Code · Opus 5.5 · cut back · to carry on without the refused message",
		);
		expect(sessionLine(open({ how: "fork", cause: "rewind" }), names)).toContain(
			"Session cut back to your edited message",
		);
	});

	it("names a session its agent no longer had (#1334 L3-04)", () => {
		expect(
			sessionLine(
				open({
					how: "handoff",
					cause: "follow_up",
					from: "claude-code",
					carried: "1 message",
					lost: "Resource not found",
				} as Partial<SessionOpening>),
				names,
			),
		).toBe(
			"New session · Claude Code · Opus 5.5 · Claude Code no longer had its session, so the conversation was carried over. It got 1 message.",
		);
	});
});

describe("sessionNotice: what the conversation says of an opening", () => {
	const level = { was: "auto", is: "full-access" } as const;
	it.each([
		["a handoff", open({ how: "handoff", harness: "opencode", model: null, from: "claude-code", carried: "1 message", level }), "New session · OpenCode · handed off from Claude Code. It got 1 message. · Permission is now Full access, as OpenCode doesn't offer Auto here"],
		["a reopened session", open({ how: "load", cause: "follow_up", level: { was: "auto", is: "auto-edits" } }), "Permission is now Auto-accept edits, as Claude Code doesn't offer Auto here"],
	])("names the level %s took in place of the thread's", (_case, opening, words) => {
		expect(sessionNotice(opening, names, null)).toBe(words);
	});

	const earlier = open({ how: "resume", cause: "follow_up", model: "sonnet" });

	it("says nothing of a first start, which has no earlier opening", () => {
		expect(sessionNotice(open({}), names, null)).toBeNull();
	});

	it.each([
		["resume", open({ how: "resume", cause: "follow_up" })],
		["load, whatever it replayed", open({ how: "load", cause: "follow_up", replayed: 3, replay: "dedupe" })],
		["load that replayed nothing", open({ how: "load", cause: "follow_up", replayed: 0 })],
		["fork", open({ how: "fork", cause: "follow_up" })],
	])("says nothing of a %s that kept its model", (_, opening) => {
		expect(sessionNotice(opening, names, open({ how: "resume", cause: "follow_up" }))).toBeNull();
		expect(sessionNotice(opening, names, null)).toBeNull();
	});

	it("says nothing of a reopening after another agent's session, which names no model change", () => {
		expect(
			sessionNotice(open({ how: "resume", cause: "follow_up" }), names, open({ harness: "opencode", model: "sonnet" })),
		).toBeNull();
	});

	it("says a model change the opening itself carries", () => {
		expect(sessionNotice(open({ how: "load", cause: "follow_up", modelFrom: "sonnet" }), names, null)).toBe(
			"Switched from Sonnet 5.5 to Opus 5.5",
		);
	});

	it("says a model change against the thread's earlier opening on the same agent", () => {
		expect(sessionNotice(open({ how: "resume", cause: "follow_up" }), names, earlier)).toBe(
			"Switched from Sonnet 5.5 to Opus 5.5",
		);
	});

	it("says a new session in an existing thread started fresh, and one a rewind started from the edited message", () => {
		expect(sessionNotice(open({ cause: "follow_up" }), names, earlier)).toBe(
			"New session · Claude Code · Opus 5.5 · started fresh",
		);
		expect(sessionNotice(open({ cause: "first" }), names, earlier)).toBe(
			"New session · Claude Code · Opus 5.5 · started fresh",
		);
		expect(sessionNotice(open({ cause: "rewind" }), names, earlier)).toBe(
			"New session · Claude Code · Opus 5.5 · started from your edited message",
		);
		expect(sessionNotice(open({ cause: "rewind" }), names, null)).toBe(
			"New session · Claude Code · Opus 5.5 · started from your edited message",
		);
	});

	it("never hides a line that says context was lost or carried: it reads exactly as the full line", () => {
		const lost = [
			open({ how: "handoff", harness: "opencode", model: null, from: "claude-code", carried: "the report" }),
			open({ how: "summary", cause: "compact" }),
			open({ how: "load_broken", carried: "1 message", cause: "idle_compact" }),
			open({ how: "return", carried: "1 message" }),
			open({ how: "return", full: "stale" }),
			open({ how: "handoff", cause: "follow_up", from: "claude-code", carried: "1 message", lost: "Resource not found" } as Partial<SessionOpening>),
		];
		const said = lost.map((o) => sessionNotice(o, names, null));
		expect(said).toEqual(lost.map((o) => sessionLine(o, names)));
		expect(said).toEqual([
			"New session · OpenCode · handed off from Claude Code. It got the report.",
			"New session · Claude Code · Opus 5.5 · started fresh with a summary · to compact",
			"New session · Claude Code · Opus 5.5 · Claude Code can't reload a session reliably, so the conversation was carried over. It got 1 message. · to compact",
			"Returned to Claude Code's own session · Opus 5.5 · it got only what it missed: 1 message",
			"Returned to Claude Code's own session · Opus 5.5 · it no longer held what it was last sent, so it got a full handoff",
			"New session · Claude Code · Opus 5.5 · Claude Code no longer had its session, so the conversation was carried over. It got 1 message.",
		]);
	});
});

describe("session divider keys (#1166)", () => {
	const base = (seq: number) => ({
		runId: "00000000-0000-4000-8000-000000000001",
		branchId: "run",
		path: [],
		seq,
		label: null,
		ts: "2026-11-17T10:00:00.000Z",
	});
	it("map back to their event, whether the opening's own event or its message draws the divider", () => {
		const events = [
			{ kind: "session_opened", ...base(3), ...open({ how: "summary", cause: "compact" }), carrier: "event" },
			{ kind: "session_opened", ...base(7), ...open({ how: "load", cause: "follow_up", modelFrom: "sonnet" }), carrier: "message" },
			{
				kind: "operator_message",
				...base(8),
				text: "Why?",
				mode: "queue",
				delivered: true,
				via: { harness: "claude-code", model: "opus", accessLevel: null, session: open({ how: "load", cause: "follow_up", modelFrom: "sonnet" }) },
			},
		] as CanonicalEvent[];
		const dividers = deriveTranscript(events).filter((i) => i.kind === "divider");
		expect(dividers.map((d) => d.key)).toEqual(["run-3", "session-run-8"]);
		expect(dividers.map((d) => itemEventKey(d.key))).toEqual(["run:3", "run:8"]);
	});

	it("draws one divider for compact-before-send: its message after the compaction draws no legacy line", () => {
		const events = [
			{ kind: "session_opened", ...base(1), ...open({ how: "load", cause: "follow_up", modelFrom: "sonnet" }), carrier: "event" },
			{ kind: "compaction", ...base(2), phase: "started", method: "agent_command" },
			{ kind: "compaction", ...base(3), phase: "completed", method: "agent_command" },
			{
				kind: "operator_message",
				...base(4),
				text: "Go on",
				mode: "queue",
				delivered: true,
				resumed: [],
				via: { harness: "claude-code", model: "opus", accessLevel: null },
			},
		] as CanonicalEvent[];
		const dividers = deriveTranscript(events).filter((i) => i.kind === "divider");
		expect(dividers.map((d) => d.key)).toEqual(["run-1"]);
	});
});
