// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	setFakeCapability,
	setFakeOpenError,
} from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

afterEach(() => {
	setFakeOpenError(null, pl.fakeState);
	for (const c of ["resume", "replayComplete", "brokenLoad", "noLoad"] as const)
		setFakeCapability(c, false, pl.fakeState);
});

type Event = { kind: string; seq: number; [k: string]: unknown };
type Run = Investigation & { cut: { turnId: string; cause: string } | null };

const live = (s: string) => ["pending", "running", "queued"].includes(s);
const run = (id: string) => pl.api<Run>(`/investigations/${id}`);
const eventsOf = async (id: string) =>
	(await pl.api<{ events: Event[] }>(`/investigations/${id}/events?limit=200`)).events;
const ended = (id: string, what: string) =>
	eventually(() => run(id), (r) => !live(r.status), what, 25_000);

/** The opens the fake recorded since `at`: which method, on which session. */
function opensSince(at: number): { method: string; sessionId: string }[] {
	const f = join(pl.fakeState, "opens.jsonl");
	if (!existsSync(f)) return [];
	return readFileSync(f, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { method: string; sessionId: string; at: number })
		.filter((o) => o.at >= at);
}

/** A finished thread whose first turn said PL-MARK-alpha, and the session it ran in. */
async function markedThread(): Promise<{ id: string; sessionId: string }> {
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "Remember PL-MARK-alpha fake-session:echo" },
	});
	const done = await ended(id, "the first turn to finish");
	expect(done.status).toBe("completed");
	return { id, sessionId: (done as unknown as { acpSessionId: string }).acpSessionId };
}

const followUp = (id: string, text: string) =>
	pl.api<{ state: string }>(`/investigations/${id}/messages`, { method: "POST", body: { text } });

const replies = (events: Event[]) =>
	events
		.filter((e) => e.kind === "agent_step")
		.map((e) => String(e.text ?? ""))
		.join("");
const opened = (events: Event[]) => events.filter((e) => e.kind === "session_opened");
const sent = (events: Event[], text: string) =>
	events.filter((e) => e.kind === "operator_message" && String(e.text ?? "").includes(text));

describe("Each reopen path carries the thread's earlier context into the next turn (#1334 L3-02)", () => {
	it.each([
		["resume", "resume", "session/resume"],
		["a marked load", "replayComplete", "session/load"],
		["a deduped load", null, "session/load"],
	] as const)("%s reopens the original session, and the agent recalls turn 1", async (_name, cap, method) => {
		const { id, sessionId } = await markedThread();
		if (cap) setFakeCapability(cap, true, pl.fakeState);
		const at = Date.now();
		expect((await followUp(id, "PL-RECALL what did I ask you to remember?")).state).toBe("resumed");
		expect((await ended(id, "the follow-up to finish")).status).toBe("completed");

		const events = await eventsOf(id);
		expect(replies(events)).toContain("recall:PL-MARK-alpha");
		expect(opensSince(at)).toEqual([expect.objectContaining({ method, sessionId })]);
		expect(sent(events, "PL-MARK-alpha")).toHaveLength(1);
		expect(sent(events, "PL-RECALL")).toHaveLength(1);
	});

	it.each([
		["a known-broken load", "brokenLoad", "load_broken"],
		["an agent with no load", "noLoad", "load_broken"],
	] as const)("%s starts one fresh session seeded with turn 1", async (_name, cap, how) => {
		const { id } = await markedThread();
		setFakeCapability(cap, true, pl.fakeState);
		const at = Date.now();
		await followUp(id, "PL-RECALL what did I ask you to remember?");
		expect((await ended(id, "the follow-up to finish")).status).toBe("completed");

		const events = await eventsOf(id);
		expect(replies(events)).toContain("recall:PL-MARK-alpha");
		expect(opensSince(at).map((o) => o.method)).toEqual(["session/new"]);
		expect(opened(events).at(-1)).toMatchObject({ how });
		expect(sent(events, "PL-MARK-alpha")).toHaveLength(1);
	});
});

describe("A session the agent will not reopen (#1334 L3-04)", () => {
	it("a missing session continues the follow-up in one fresh session that says why, with turn 1 carried over", async () => {
		const { id, sessionId } = await markedThread();
		setFakeOpenError({ code: -32002, message: "Resource not found" }, pl.fakeState);
		const at = Date.now();
		await followUp(id, "PL-RECALL what did I ask you to remember?");
		expect((await ended(id, "the follow-up to finish")).status).toBe("completed");

		const events = await eventsOf(id);
		expect(opensSince(at).map((o) => [o.method, o.method === "session/new" ? "new" : o.sessionId])).toEqual([
			["session/load", sessionId],
			["session/new", "new"],
		]);
		expect(opened(events).at(-1)).toMatchObject({ how: "handoff", lost: "Resource not found" });
		expect(replies(events)).toContain("recall:PL-MARK-alpha");
		expect(sent(events, "PL-RECALL")).toHaveLength(1);
	});

	it.each([
		["an expired sign-in", { code: -32000, message: "Authentication required" }, "sign_in", "OpenCode needs you to sign in again before it can reopen this thread's session."],
		["an unclassified refusal", { code: -32603, message: "boom" }, "reopen", "OpenCode refused to reopen this thread's session: boom. Resume asks again; PrismaLens never starts a new session on its own."],
	] as const)("%s leaves the follow-up cut with its exact reason, opens no new session, and Resume runs it once", async (_name, err, cause, text) => {
		const { id } = await markedThread();
		setFakeOpenError(err, pl.fakeState);
		const at = Date.now();
		await followUp(id, "PL-RECALL what did I ask you to remember?");
		const cut = await eventually(() => run(id), (r) => !live(r.status) && !!r.cut, "the refused follow-up to be cut", 25_000);

		// A follow-up on a finished thread keeps the thread's status; the cut is what waits for Resume.
		expect(cut.status).toBe("completed");
		expect(cut.error).toBe(`Not resumed: ${text}`);
		expect(cut.cut).toEqual({ turnId: expect.any(String), cause });
		expect(opensSince(at).map((o) => o.method)).toEqual(["session/load"]);
		const before = await eventsOf(id);
		expect(before.at(-1)).toMatchObject({ kind: "run_interrupted", reason: cause, turnId: cut.cut?.turnId });
		expect(sent(before, "PL-RECALL")).toHaveLength(0);

		setFakeOpenError(null, pl.fakeState);
		const turnId = cut.cut?.turnId as string;
		const clicks = await Promise.allSettled([
			pl.api(`/investigations/${id}/resume`, { method: "POST", body: { turnId } }),
			pl.api(`/investigations/${id}/resume`, { method: "POST", body: { turnId } }),
		]);
		expect(clicks.map((c) => c.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect((await ended(id, "the resumed follow-up to finish")).status).toBe("completed");

		const after = await eventsOf(id);
		expect(replies(after)).toContain("recall:PL-MARK-alpha");
		expect(sent(after, "PL-RECALL")).toHaveLength(1);
		expect((await run(id)).cut).toBeNull();
	});
});
