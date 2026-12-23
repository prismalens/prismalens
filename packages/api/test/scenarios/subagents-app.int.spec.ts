// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 45_000 }); // slowest test 14840 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

type Subagent = Extract<CanonicalEvent, { kind: "subagent" }>;

async function events(runId: string): Promise<CanonicalEvent[]> {
	const page = await pl.api<{ events: CanonicalEvent[] }>(
		`${threadPath(runId)}/events?limit=200`,
	);
	return page.events;
}

const cancel = (runId: string, sessionId: string) =>
	pl.fetchAs("POST", `${threadPath(runId)}/subagents/${sessionId}/cancel`, {});

async function startRun(service: string, session: string): Promise<string> {
	return pl.startChat(`${service}Slow fake-session:${session}`);
}

describe("Walk: the user answers a sub-agent's ask and stops it where its agent allows (#1025)", () => {
	it("Given a run whose agent starts two sub-agents, When the user answers one's ask and stops it, Then the granted stop reaches it, the refused one is turned away, and the rows say how each ended", async () => {
		const runId = await startRun("shelves", "subagents");

		const ask = await eventually(
			async () => (await events(runId)).find((e) => e.kind === "permission_ask"),
			(e) => Boolean(e),
			"the sub-agent's ask",
			30_000,
		);
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		expect(ask.source).toEqual({
			kind: "subagent",
			sessionId: "sub-deploys",
			title: "Check deploys",
		});
		await pl.api(`${threadPath(runId)}/asks/${ask.askId}`, {
			method: "POST",
			body: { answer: { kind: "permission", decision: "approve" } },
		});

		// Not started yet: nothing to stop.
		expect((await cancel(runId, "sub-metrics")).status).toBe(409);

		await eventually(
			async () => (await (await pl.prisma()).subagentSession.findMany({ where: { investigationId: runId } })),
			(rows) => rows.some((r) => r.sessionId === "sub-deploys" && r.state === "running"),
			"the sub-agent's row",
			30_000,
		);
		const stopped = await cancel(runId, "sub-deploys");
		expect(stopped.status).toBe(200);
		expect(await stopped.json()).toEqual({ state: "cancelling" });

		await eventually(
			async () => (await (await pl.prisma()).subagentSession.findMany({ where: { investigationId: runId } })),
			(rows) => rows.some((r) => r.sessionId === "sub-metrics"),
			"the second sub-agent's row",
			30_000,
		);
		const refused = await cancel(runId, "sub-metrics");
		expect(refused.status).toBe(403);
		expect(JSON.stringify(await refused.json())).toContain("does not let PrismaLens stop");

		const all = await eventually(
			() => events(runId),
			(evs) => evs.some((e) => e.kind === "branch_done" && e.reason === "submitted"),
			"the parent to finish",
			60_000,
		);
		const ends = Object.fromEntries(
			all
				.filter((e): e is Subagent => e.kind === "subagent" && !!e.state && e.phase === "state")
				.map((e) => [e.sessionId, e.state]),
		);
		expect(ends).toEqual({ "sub-deploys": "cancelled", "sub-metrics": "completed" });
		const rows = await (await pl.prisma()).subagentSession.findMany({
			where: { investigationId: runId },
			orderBy: { startedAt: "asc" },
		});
		expect(rows.map((r) => [r.sessionId, r.state, r.canCancel, !!r.endedAt])).toEqual([
			["sub-deploys", "cancelled", true, true],
			["sub-metrics", "completed", false, true],
		]);
		expect(rows[0]?.task).toBe("Read the last deploys of the books service");

		// A finished run's sub-agents cannot be stopped again.
		expect((await cancel(runId, "sub-deploys")).status).toBe(409);
	}, 120_000);

	it("Given an agent that sends no sub-agent sessions and a helper's helpers, When the thread's links are read, Then each helper's row names its immediate parent and ends by its own result", async () => {
		const runId = await startRun("shelves", "subagents-nested");
		const all = await eventually(
			() => events(runId),
			(evs) => evs.some((e) => e.kind === "branch_done"),
			"the run to finish",
			60_000,
		);
		const links = await pl.api<{
			subagents: { sessionId: string; parentSessionId: string | null; state: string; endedAt: string | null }[];
		}>(`${threadPath(runId)}/links`);
		const rows = [...links.subagents].sort((a, b) => a.sessionId.localeCompare(b.sessionId));
		expect(rows.map((r) => [r.sessionId, r.parentSessionId, r.state, r.endedAt !== null])).toEqual([
			["INNER_A", "OUTER", "completed", true],
			["INNER_B", "OUTER", "failed", true],
			["OUTER", null, "completed", true],
		]);
		// Each row ends at the time of its own call's result.
		const resultAt = (id: string) =>
			all.find((e) => e.kind === "tool_result" && e.result.toolCallId === id)?.ts;
		expect(rows.map((r) => [r.sessionId, Date.parse(r.endedAt ?? "")])).toEqual(
			["INNER_A", "INNER_B", "OUTER"].map((id) => [id, Date.parse(resultAt(id) ?? "no result")]),
		);
		expect(
			all.filter((e) => e.kind === "tool_result" && e.result.toolCallId === "INNER_A").map((e) => "path" in e && e.path),
		).toEqual([["OUTER"]]);
	}, 120_000);
});
