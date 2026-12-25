// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setFakeOpenError } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterEach(() => {
	setFakeOpenError(null, pl.fakeState);
});

afterAll(async () => {
	await pl.dispose();
});

interface RunDetail extends Investigation {
	liveTurn?: string | null;
	acpSessionId?: string | null;
	cut?: { turnId: string; cause: string } | null;
}

interface OpenEntry {
	method: string;
	sessionId: string;
	at: number;
}

async function runDetail(id: string): Promise<RunDetail> {
	return pl.api<RunDetail>(`${threadPath(id)}`);
}

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	return (await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;
}

function readOpens(): OpenEntry[] {
	try {
		return readFileSync(join(pl.fakeState, "opens.jsonl"), "utf8")
			.split(/\r?\n/)
			.filter(Boolean)
			.map((l) => JSON.parse(l) as OpenEntry);
	} catch {
		return [];
	}
}

async function startCompletedThread(): Promise<RunDetail> {
	const { investigationId } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: "Remember PL-MARK-alpha fake-session:echo",
		},
	});
	return eventually(
		() => runDetail(investigationId),
		(r) => r.status === "completed" && r.liveTurn === null,
		"initial thread to complete",
		20_000,
	);
}

describe("L3-04 session reopen refusals (#1334)", () => {
	it.each([
		{
			name: "auth (-32000)",
			err: { code: -32000, message: "Authentication required" },
			cause: "sign_in",
			text: "OpenCode needs you to sign in again before it can reopen this thread's conversation.",
		},
		{
			name: "unclassified (-32603 boom)",
			err: { code: -32603, message: "boom" },
			cause: "reopen",
			text: `OpenCode could not reopen this thread's conversation ("boom"). Resume tries again.`,
		},
	])(
		"$name cuts the refused follow-up, keeps completed status, and Resume recalls turn 1 once",
		async ({ err, cause, text }) => {
			const initial = await startCompletedThread();
			const opensBefore = readOpens().length;

			setFakeOpenError(err, pl.fakeState);
			await pl.api(`${threadPath(initial.id)}/messages`, {
				method: "POST",
				body: { text: "PL-RECALL check" },
			});

			const refused = await eventually(
				() => runDetail(initial.id),
				(r) =>
					readOpens().length > opensBefore &&
					!["pending", "running"].includes(r.status) &&
					r.liveTurn === null &&
					// The run's end writes the row non-live first; the cut lands in a later write (#1334).
					r.cut !== null &&
					r.error !== null,
				"follow-up refusal to settle with its cut",
				20_000,
			);

			expect(refused.status).toBe("completed");
			expect(refused.error).toBe(`Not resumed: ${text}`);
			expect(refused.cut).toEqual({
				turnId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				cause,
			});
			expect(readOpens().slice(opensBefore).map((o) => o.method)).toEqual(["session/load"]);

			const eventsAfterRefusal = await eventsOf(initial.id);
			expect(eventsAfterRefusal.at(-1)).toMatchObject({
				kind: "run_interrupted",
				reason: cause,
				turnId: refused.cut?.turnId,
			});
			expect(
				eventsAfterRefusal.flatMap((e) =>
					e.kind === "operator_message" && e.text.includes("PL-RECALL") ? [[e.text, e.delivered]] : [],
				),
			).toEqual([["PL-RECALL check", false]]);

			setFakeOpenError(null, pl.fakeState);
			const turnId = refused.cut?.turnId;
			const [resA, resB] = await Promise.all([
				pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, { turnId }),
				pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, { turnId }),
			]);
			expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([200, 409]);

			const resumed = await eventually(
				() => runDetail(initial.id),
				(r) => r.status === "completed" && r.liveTurn === null && r.cut === null,
				"resumed turn to complete",
				20_000,
			);
			expect(resumed.cut).toBeNull();

			const eventsAfterResume = await eventsOf(initial.id);
			const recallReplies = eventsAfterResume.filter(
				(e) => e.kind === "agent_step" && e.text.includes("recall:PL-MARK-alpha"),
			);
			expect(recallReplies).toHaveLength(1);
			const recallMsgs = eventsAfterResume.filter(
				(e) => e.kind === "operator_message" && e.delivered && e.text.includes("PL-RECALL"),
			);
			expect(recallMsgs).toHaveLength(1);
		},
	);

	it("a rejected key (-32603 invalid x-api-key) at reopen fails Blocked as key_rejected and is never cut for sign-in", async () => {
		const initial = await startCompletedThread();
		const opensBefore = readOpens().length;

		setFakeOpenError({ code: -32603, message: "invalid x-api-key" }, pl.fakeState);
		await pl.api(`${threadPath(initial.id)}/messages`, {
			method: "POST",
			body: { text: "PL-RECALL check" },
		});

		const blocked = await eventually(
			async () => (await eventsOf(initial.id)).findLast((e) => e.kind === "provider_blocked"),
			(e) => e?.kind === "provider_blocked" && e.mode === "key_rejected",
			"the key_rejected provider_blocked event",
			20_000,
		);
		expect(blocked).toMatchObject({ kind: "provider_blocked", mode: "key_rejected" });
		const settled = await eventually(
			() => runDetail(initial.id),
			(r) =>
				readOpens().length > opensBefore &&
				!["pending", "running"].includes(r.status) &&
				r.liveTurn === null,
			"rejected-key refusal to settle",
			20_000,
		);

		expect(readOpens().slice(opensBefore).map((o) => o.method)).toEqual(["session/load"]);
		expect(settled.cut ?? null).toBeNull();
		expect(settled.status).toBe("completed");
		expect((settled.error ?? "").startsWith("Not resumed:")).toBe(false);

		const lastError = (await eventsOf(initial.id)).findLast((e) => e.kind === "error");
		expect(lastError).toMatchObject({
			kind: "error",
			failure: { mode: "key_rejected" },
		});
	});

	it("missing (-32002 Resource not found) falls back to one session/new handoff with lost and recalls turn 1", async () => {
		const initial = await startCompletedThread();
		const originalSessionId = initial.acpSessionId;
		const opensBefore = readOpens().length;

		setFakeOpenError({ code: -32002, message: "Resource not found" }, pl.fakeState);
		await pl.api(`${threadPath(initial.id)}/messages`, {
			method: "POST",
			body: { text: "PL-RECALL check" },
		});

		const done = await eventually(
			() => runDetail(initial.id),
			(r) =>
				readOpens().length > opensBefore &&
				!["pending", "running"].includes(r.status) &&
				r.liveTurn === null,
			"missing-session handoff follow-up to complete",
			20_000,
		);

		expect(done.status).toBe("completed");
		expect(done.error).toBeNull();

		const opensSince = readOpens().slice(opensBefore);
		expect(opensSince.map((o) => o.method)).toEqual(["session/load", "session/new"]);
		expect(opensSince[0]?.sessionId).toBe(originalSessionId);
		expect(opensSince[1]?.sessionId).toBe(done.acpSessionId);

		const allEvents = await eventsOf(initial.id);
		const opened = allEvents.filter((e) => e.kind === "session_opened");
		expect(opened.at(-1)).toMatchObject({
			kind: "session_opened",
			how: "handoff",
			lost: "Resource not found",
		});
		expect(
			allEvents.some(
				(e) => e.kind === "agent_step" && e.text.includes("recall:PL-MARK-alpha"),
			),
		).toBe(true);
	});
});
