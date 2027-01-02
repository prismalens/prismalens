// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, PendingAsk } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

type Level = { accessLevel: string | null; agentMode: string | null };

let repos = 0;
const start = async (session: string, accessLevel: string) =>
	(
		await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId: (await pl.projectWithRepo(`${session}-${++repos}`)).id },
				text: `fake-session:${session} Plan the change`,
				harness: "claude-code",
				accessLevel,
			},
		})
	).threadId;

const waitingAsk = async (id: string): Promise<PendingAsk> => {
	const asks = await eventually(
		async () =>
			(await pl.api<{ asks: { ask: PendingAsk; ended: boolean }[] }>("/threads/asks")).asks.filter(
				(a) => a.ask.threadId === id && !a.ended,
			),
		(all) => all.length > 0,
		"an ask that waits",
		30_000,
	);
	return (asks[0] as { ask: PendingAsk }).ask;
};

const answer = (id: string, askId: string, body: object) =>
	pl.api(`${threadPath(id)}/asks/${askId}`, {
		method: "POST",
		body: { answer: { kind: "permission", ...body } },
	});

const send = (id: string, text: string) =>
	pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text } });

const events = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;

/** Waits for the agent's words, then for the turn's end, and returns the level and mode the thread shows. */
const shownAfter = async (id: string, words: string): Promise<Level> => {
	await eventually(
		() => events(id),
		(all) => all.some((e) => e.kind === "agent_step" && e.text.includes(words)),
		`the agent says "${words}"`,
		30_000,
	);
	const { accessLevel, agentMode } = await eventually(
		() => pl.api<Level & { status: string }>(threadPath(id)),
		(t) => t.status === "completed",
		"the turn to end",
		30_000,
	);
	return { accessLevel, agentMode };
};

describe("Walk: an agent asks to switch its mode", () => {
	it("Given the person lets it plan, Then it still plans at the next message, and the way out they pick is the thread's level from then on", async () => {
		const id = await start("switch-mode", "supervised");
		const enter = await waitingAsk(id);
		expect([enter.title, enter.permission?.toolKind, enter.permission?.why]).toEqual([
			"Enter Plan Mode",
			"switch_mode",
			"mode_switch",
		]);
		await answer(id, enter.askId, { decision: "approve" });
		expect(await shownAfter(id, "First turn in plan.")).toEqual({
			accessLevel: "supervised",
			agentMode: "plan",
		});

		await send(id, "Go on");
		const leave = await waitingAsk(id);
		expect(leave.permission?.options.map((o) => o.name)).toEqual([
			"Yes, and use auto mode",
			"Yes, and bypass permissions",
			"Yes, manually approve edits",
			"No, keep planning",
		]);
		await answer(id, leave.askId, { decision: "approve", option: 0 });
		expect(await shownAfter(id, "Second turn ends in auto.")).toEqual({
			accessLevel: "auto",
			agentMode: "auto",
		});
		const said = (await events(id)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");
		expect(said).toContain("Second turn starts in plan.");

		await send(id, "And now");
		expect(await shownAfter(id, "Third turn in auto.")).toEqual({
			accessLevel: "auto",
			agentMode: "auto",
		});
	});

	it("Given it refuses the approved mode at the next message, Then the thread shows the mode it fell back to", async () => {
		const id = await start("switch-mode", "supervised");
		await answer(id, (await waitingAsk(id)).askId, { decision: "approve" });
		expect((await shownAfter(id, "First turn in plan.")).agentMode).toBe("plan");

		setFakeCapability("refusePlan", true, pl.fakeState);
		try {
			await send(id, "And now");
			expect(await shownAfter(id, "Third turn in default.")).toEqual({
				accessLevel: "supervised",
				agentMode: "default",
			});
		} finally {
			setFakeCapability("refusePlan", false, pl.fakeState);
		}
	});

	it("Given an approved switch, When the agent at once takes another mode unasked, Then it goes back to the approved one", async () => {
		const id = await start("switch-twice", "supervised");
		await answer(id, (await waitingAsk(id)).askId, { decision: "approve" });
		expect(await shownAfter(id, "Turn in plan.")).toEqual({
			accessLevel: "supervised",
			agentMode: "plan",
		});
		expect(
			(await events(id)).flatMap((e) =>
				e.kind === "permission_answer" && e.outcome === "mode_kept" ? [e.switched] : [],
			),
		).toEqual([{ to: "Bypass Permissions", back: true }]);
	});

	it("Given Full access, When the person declines, Then the agent keeps its mode and the thread its level", async () => {
		const id = await start("switch-mode", "full-access");
		await answer(id, (await waitingAsk(id)).askId, { decision: "deny" });
		expect(await shownAfter(id, "First turn in bypassPermissions.")).toEqual({
			accessLevel: "full-access",
			agentMode: "bypassPermissions",
		});
	});

	it("Given an agent that switches without asking, Then it is set back and the thread says so", async () => {
		const id = await start("switch-unasked", "full-access");
		expect(await shownAfter(id, "Turn in bypassPermissions.")).toEqual({
			accessLevel: "full-access",
			agentMode: "bypassPermissions",
		});
		expect(
			(await events(id)).flatMap((e) =>
				e.kind === "permission_answer" ? [[e.outcome, e.switched]] : [],
			),
		).toEqual([["mode_kept", { to: "Plan", back: true }]]);
	});
});
