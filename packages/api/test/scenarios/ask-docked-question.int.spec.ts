// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	PendingAsk,
} from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 35_000 }); // slowest test 11461 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

async function events(runId: string): Promise<CanonicalEvent[]> {
	const page = await pl.api<{ events: CanonicalEvent[] }>(
		`${threadPath(runId)}/events?limit=200`,
	);
	return page.events;
}

/** The run's newest ask the dock would show, from its events. */
async function openAsk(runId: string, kind: PendingAsk["kind"]) {
	return eventually(
		async () => {
			const all = await events(runId);
			const closed = new Set(
				all.flatMap((e) => (e.kind === "ask_closed" ? [e.askId] : [])),
			);
			return all
				.flatMap((e) => (e.kind === "ask_opened" ? [e.ask] : []))
				.find((a) => a.kind === kind && !closed.has(a.askId));
		},
		(a) => Boolean(a),
		`an open ${kind} ask`,
		30_000,
	);
}

describe("Walk: the agent asks a question and for input, and the dock answers (#1024)", () => {
	it("Given a run whose agent elicits a choice and a form, When the person answers both, Then the agent receives each answer and the thread list showed what it asked", async () => {
		const runId = await pl.startChat("fake-session:elicit");

		const question = await openAsk(runId, "question");
		expect(question).toMatchObject({
			title: "Which environment is slow?",
			requiresHost: false,
			source: { kind: "agent" },
		});
		expect(question?.questions?.[0]).toMatchObject({
			id: "question_0",
			allowOther: true,
			options: [
				{ id: "staging", label: "Staging", description: "The canary cluster" },
				{ id: "prod", label: "Production" },
			],
		});

		const feed = await pl.api<{
			units: { threads: { id: string; waitingAsk?: unknown }[] }[];
		}>("/threads/feed");
		const row = feed.units.flatMap((u) => u.threads).find((t) => t.id === runId);
		expect(row?.waitingAsk).toEqual({
			askId: question?.askId,
			kind: "question",
			title: "Which environment is slow?",
		});

		const answered = await pl.api<{ outcome: string }>(
			`${threadPath(runId)}/asks/${question?.askId}`,
			{
				method: "POST",
				body: {
					answer: {
						kind: "question",
						answers: { question_0: { options: ["prod"], other: "canary too" } },
					},
				},
			},
		);
		expect(answered).toEqual({ outcome: "answered" });
		await expect(
			pl.api(`${threadPath(runId)}/asks/${question?.askId}`, {
				method: "POST",
				body: { answer: { kind: "decline" } },
			}),
		).rejects.toThrow(/409/);

		const input = await openAsk(runId, "input");
		expect(input?.input?.schema.required).toEqual(["hours"]);
		await pl.api(`${threadPath(runId)}/asks/${input?.askId}`, {
			method: "POST",
			body: { answer: { kind: "input", values: { hours: 6, includeDeploys: true } } },
		});

		const said = await eventually(
			async () =>
				(await events(runId))
					.flatMap((e) => (e.kind === "agent_step" ? [e.text] : []))
					.join(""),
			(text) => text.includes('"hours":6'),
			"the agent says both answers back",
			30_000,
		);
		expect(said).toContain(
			'You answered: {"action":"accept","content":{"question_0":"prod","question_0_custom":"canary too"}}',
		);
		expect(said).toContain('{"action":"accept","content":{"hours":6,"includeDeploys":true}}');
		const closings = (await events(runId)).flatMap((e) =>
			e.kind === "ask_closed" ? [e.outcome] : [],
		);
		expect(closings).toEqual(["answered", "answered"]);
	}, 60_000);

	it("Given a run whose agent asks a question it can do without, When the person skips it, Then the agent hears no answer and carries on", async () => {
		const runId = await pl.startChat("fake-session:elicit");
		const question = await openAsk(runId, "question");
		await pl.api(`${threadPath(runId)}/asks/${question?.askId}`, {
			method: "POST",
			body: { answer: { kind: "decline" } },
		});
		const next = await openAsk(runId, "input");
		expect(next?.title).toBe("How far back should I look?");
		const all = await events(runId);
		expect(
			all.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join(""),
		).toContain('You answered: {"action":"accept","content":{}}');
		expect(
			all.flatMap((e) => (e.kind === "ask_closed" ? [e.outcome] : [])),
		).toEqual(["declined"]);
		expect(all.filter((e) => e.kind === "error")).toEqual([]);
	}, 60_000);

	it("Given an unattended scheduled run, When its agent elicits, Then the question is declined at once and no ask waits", async () => {
		const runId = await pl.scheduledRun("Authors check", "Check authors fake-session:elicit");
		const opened = await eventually(
			async () => (await events(runId)).flatMap((e) => (e.kind === "ask_opened" ? [e.ask] : [])),
			(asks) => asks.length > 0,
			"the scheduled run's question to open",
			30_000,
		);
		expect(opened.map((a) => [a.kind, a.title])).toEqual([["question", "Which environment is slow?"]]);
		const feed = await pl.api<{ units: { threads: { id: string; waitingAsk?: unknown }[] }[] }>("/threads/feed");
		expect(feed.units.flatMap((u) => u.threads).find((t) => t.id === runId)?.waitingAsk).toEqual({
			askId: opened[0]?.askId,
			kind: "question",
			title: "Which environment is slow?",
		});
		expect((await events(runId)).some((e) => e.kind === "ask_closed")).toBe(false);
	}, 60_000);

	it("Given a permission ask, When the person denies it with a reason, Then the refusal and the reason reach the agent in one message", async () => {
		const runId = await pl.startChat("fake-session:ask");
		const ask = await eventually(
			async () => (await events(runId)).find((e) => e.kind === "permission_ask"),
			(e) => Boolean(e),
			"the permission ask",
			30_000,
		);
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		const out = await pl.api<{ outcome: string }>(
			`${threadPath(runId)}/asks/${ask.askId}`,
			{
				method: "POST",
				body: {
					answer: {
						kind: "permission",
						decision: "deny",
						reason: "Write to the scratch folder instead",
					},
				},
			},
		);
		expect(out).toEqual({ outcome: "denied" });
		const after = await eventually(
			() => events(runId),
			(all) =>
				all.some(
					(e) =>
						e.kind === "agent_step" &&
						e.text.includes("Write to the scratch folder instead"),
				),
			"the agent answers the reason",
			30_000,
		);
		expect(
			after.find((e) => e.kind === "permission_answer" && e.askId === ask.askId),
		).toMatchObject({
			outcome: "denied",
			reason: "Write to the scratch folder instead",
		});
		const told = after.flatMap((e) =>
			e.kind === "operator_message" && e.text.includes("Write to the scratch folder instead")
				? [{ firstLine: e.text.split("\n")[0], origin: e.origin?.kind, delivered: e.delivered }]
				: [],
		);
		expect(told).toEqual([
			{
				firstLine: `Declined. The person's reason: "Write to the scratch folder instead"`,
				origin: "system",
				delivered: true,
			},
		]);
	}, 60_000);
});
