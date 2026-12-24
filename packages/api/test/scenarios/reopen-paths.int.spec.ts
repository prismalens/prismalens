// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	setFakeCapability,
	setFakeOpenError,
} from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 60_000 }); // two short fake turns and a reopen; 6x a 10 s run (#1154)

const STEP_MS = 30_000;
const MARK = "PL-MARK-alpha";
const SEED = `Remember ${MARK} fake-session:echo`;

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	// Titles off: the thread namer opens its own session beside turn 1 in either order (#1435).
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
}, 60_000);
afterEach(() => {
	for (const cap of ["resume", "replayComplete", "brokenLoad", "noLoad"] as const)
		setFakeCapability(cap, false, pl.fakeState);
	setFakeOpenError(null, pl.fakeState);
});
afterAll(async () => {
	await pl.dispose();
});

type Thread = Investigation & {
	acpSessionId?: string | null;
	error?: string | null;
	cut?: { turnId: string; cause: string } | null;
};
type OperatorMessage = Extract<CanonicalEvent, { kind: "operator_message" }>;
type Opened = Extract<CanonicalEvent, { kind: "session_opened" }>;
interface Open {
	method: string;
	sessionId: string;
}

const thread = (id: string) => pl.api<Thread>(`${threadPath(id)}`);
const done = (i: Investigation) => !["pending", "running"].includes(i.status);

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const page = await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`);
	return page.events;
}

/** Every open the fake agent answered or refused, oldest first: session/new, load and resume. */
function opens(): Open[] {
	const file = join(pl.fakeState, "opens.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((l) => {
			const { method, sessionId } = JSON.parse(l) as Open;
			return { method, sessionId };
		});
}

const operatorTexts = (events: CanonicalEvent[]): string[] =>
	events.filter((e): e is OperatorMessage => e.kind === "operator_message").map((e) => e.text);
const openings = (events: CanonicalEvent[]) =>
	events.filter((e): e is Opened => e.kind === "session_opened");

/**
 * Turn 1 plants the mark; returns the thread and the session turn 1 opened. The readiness
 * probe before a run opens a session of its own first, so turn 1's own `session/new` must be
 * the last open.
 */
async function turnOne(): Promise<{ id: string; original: string }> {
	const started = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: SEED },
	});
	const id = started.investigationId;
	const first = await eventually(() => thread(id), done, "turn 1", STEP_MS);
	expect(first.status).toBe("completed");
	const original = first.acpSessionId as string;
	expect(opens().at(-1)).toEqual({ method: "session/new", sessionId: original });
	return { id, original };
}

const recall = (id: string) =>
	pl.api(`${threadPath(id)}/messages`, {
		method: "POST",
		body: { text: "PL-RECALL which mark did I give you?" },
	});

/** The turn's agent text, the last message a run's events hold. */
const lastReply = (events: CanonicalEvent[]): string | undefined =>
	events.filter((e): e is Extract<CanonicalEvent, { kind: "agent_step" }> => e.kind === "agent_step").at(-1)?.text;

/** Turn 1 and the recall turn are each one operator message, however the session reopened. */
function expectOneMessageEach(events: CanonicalEvent[]): void {
	expect(operatorTexts(events).filter((t) => t.includes(MARK))).toHaveLength(1);
	expect(recalls(events).filter((delivered) => delivered)).toHaveLength(1);
}

/** Whether each stored recall message reached its agent. */
const recalls = (events: CanonicalEvent[]): boolean[] =>
	events.flatMap((e) => (e.kind === "operator_message" && e.text.includes("PL-RECALL") ? [e.delivered] : []));

const native = [
	{ path: "resume", cap: "resume", method: "session/resume", how: "resume" },
	{ path: "load with a replay marker", cap: "replayComplete", method: "session/load", how: "load" },
	{ path: "load with dedupe", cap: null, method: "session/load", how: "load" },
] as const;

describe("Each reopen path carries turn 1 into the next turn (#1334 L3-02)", () => {
	it.each(native)(
		"Given $path, When a follow-up asks for the mark, Then the original session is reopened with $method, the opening is $how and the reply is recall:PL-MARK-alpha",
		async ({ cap, method, how }) => {
			const { id, original } = await turnOne();
			const sinceTurnOne = opens().length;
			if (cap) setFakeCapability(cap, true, pl.fakeState);
			await recall(id);
			const end = await eventually(() => thread(id), done, "the follow-up", STEP_MS);
			expect(end.status).toBe("completed");

			expect(opens().slice(sinceTurnOne)).toEqual([{ method, sessionId: original }]);
			expect(end.acpSessionId).toBe(original);
			const events = await eventsOf(id);
			expect(openings(events).at(-1)).toMatchObject({ how });
			expect(lastReply(events)).toBe(`recall:${MARK}`);
			expectOneMessageEach(events);
		},
	);

	it.each([
		{ path: "a load known to be broken", cap: "brokenLoad" },
		{ path: "an agent with no load", cap: "noLoad" },
	] as const)(
		"Given $path, When a follow-up asks for the mark, Then one session/new starts with turn 1 carried, the opening is load_broken and the reply is recall:PL-MARK-alpha",
		async ({ cap }) => {
			const { id, original } = await turnOne();
			const sinceTurnOne = opens().length;
			setFakeCapability(cap, true, pl.fakeState);
			await recall(id);
			const end = await eventually(() => thread(id), done, "the follow-up", STEP_MS);
			expect(end.status).toBe("completed");

			const since = opens().slice(sinceTurnOne);
			expect(since.map((o) => o.method)).toEqual(["session/new"]);
			expect(since[0]?.sessionId).not.toBe(original);
			const events = await eventsOf(id);
			expect(openings(events).at(-1)).toMatchObject({ how: "load_broken" });
			expect(lastReply(events)).toBe(`recall:${MARK}`);
			expectOneMessageEach(events);
		},
	);

	it("Given the agent no longer has the session, When a follow-up asks for the mark, Then it loads the original id, starts one session/new, the opening is a handoff naming what was lost, and the reply is recall:PL-MARK-alpha", async () => {
		const { id, original } = await turnOne();
		const sinceTurnOne = opens().length;
		setFakeOpenError({ code: -32002, message: "Resource not found" }, pl.fakeState);
		await recall(id);
		const end = await eventually(() => thread(id), done, "the follow-up", STEP_MS);
		expect(end.status).toBe("completed");

		const since = opens().slice(sinceTurnOne);
		expect(since.map((o) => o.method)).toEqual(["session/load", "session/new"]);
		expect(since[0]?.sessionId).toBe(original);
		const events = await eventsOf(id);
		expect(openings(events).at(-1)).toMatchObject({ how: "handoff", lost: "Resource not found" });
		expect(lastReply(events)).toBe(`recall:${MARK}`);
		expectOneMessageEach(events);
	});

	// The follow-up's reopen is refused (signed out), which cuts the turn; Resume asks again once
	// the agent is back. It must reopen the same session by the same path and run the one recall turn.
	it.each(native)(
		"Given $path and a follow-up its agent refused to reopen, When Resume runs it again, Then $method reopens the original session a second time, the opening is $how and the reply is recall:PL-MARK-alpha",
		async ({ cap, method, how }) => {
			const { id, original } = await turnOne();
			const sinceTurnOne = opens().length;
			if (cap) setFakeCapability(cap, true, pl.fakeState);
			setFakeOpenError({ code: -32000, message: "Authentication required" }, pl.fakeState);
			await recall(id);
			const cutThread = await eventually(
				() => thread(id),
				(t) => done(t) && !!t.cut,
				"the cut turn",
				STEP_MS,
			);
			const turnId = (cutThread.cut as { turnId: string }).turnId;
			// Kept while the turn waits for Resume, and not said to have reached the agent.
			expect(recalls(await eventsOf(id))).toEqual([false]);

			setFakeOpenError(null, pl.fakeState);
			await pl.api(`${threadPath(id)}/resume`, { method: "POST", body: { turnId } });
			const end = await eventually(() => thread(id), (t) => done(t) && !t.cut, "Resume", STEP_MS);
			expect(end.status).toBe("completed");

			expect(opens().slice(sinceTurnOne)).toEqual([
				{ method, sessionId: original },
				{ method, sessionId: original },
			]);
			const events = await eventsOf(id);
			expect(openings(events).at(-1)).toMatchObject({ how });
			expect(lastReply(events)).toBe(`recall:${MARK}`);
			expectOneMessageEach(events);
		},
	);
});
