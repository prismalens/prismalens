// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, PendingAsk } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const events = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;

/** The one ask the thread waits on. */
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
	expect(asks).toHaveLength(1);
	return (asks[0] as { ask: PendingAsk }).ask;
};

const start = async (repositoryId: string) =>
	(
		await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId },
				text: "fake-session:ask-again Run the tests",
				accessLevel: "supervised",
			},
		})
	).threadId;

const answer = (id: string, askId: string, body: object) =>
	pl.api(`${threadPath(id)}/asks/${askId}`, {
		method: "POST",
		body: { answer: { kind: "permission", ...body } },
	});

/** What the agent said, once its turn ended. */
const said = async (id: string, words: string) => {
	const all = await eventually(
		() => events(id),
		(list) => list.some((e) => e.kind === "agent_step" && e.text.includes(words)),
		`the agent says "${words}"`,
		30_000,
	);
	await eventually(
		() => pl.api<{ status: string }>(threadPath(id)),
		(t) => t.status === "completed",
		"the turn to end",
		30_000,
	);
	return all.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");
};

describe("Walk: a person picks an answer the agent offers to remember", () => {
	it("Given an ask with two such answers, When the person picks the second, Then the agent gets that very option, and its next ask, here or in another thread, waits for the person", async () => {
		const project = await pl.projectWithRepo("always-here");
		const id = await start(project.id);
		const first = await waitingAsk(id);
		expect(first.permission?.options).toEqual([
			{ optionId: "once", name: "Yes", kind: "allow_once", at: 0 },
			{
				optionId: "always-cart",
				name: "Yes, and don't ask again for pnpm test cart",
				kind: "allow_always",
				at: 1,
			},
			{
				optionId: "always-pnpm",
				name: "Yes, and don't ask again for pnpm commands in this project",
				kind: "allow_always",
				at: 2,
			},
			{ optionId: "reject", name: "No", kind: "reject_once", at: 3 },
		]);
		expect(await answer(id, first.askId, { decision: "approve", option: 2 })).toEqual({
			outcome: "approved",
		});
		expect(await said(id, "The cart tests ran.")).toContain("Permission reply: always-pnpm.");

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Again" } });
		const second = await waitingAsk(id);
		expect([second.askId === first.askId, second.detail]).toEqual([false, "pnpm test cart"]);
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });

		const other = await start(project.id);
		expect((await waitingAsk(other)).detail).toBe("pnpm test cart");
		await pl.api(`${threadPath(other)}/cancel`, { method: "POST" });
	});

	it("Given an ask, When an answer names an option the agent did not offer, Then it is refused and the ask still waits", async () => {
		const id = await start((await pl.projectWithRepo("not-offered")).id);
		const ask = await waitingAsk(id);
		const res = await pl.fetchAs("POST", `${threadPath(id)}/asks/${ask.askId}`, {
			answer: { kind: "permission", decision: "approve", option: 4 },
		});
		expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([400, "BAD_REQUEST"]);
		expect((await waitingAsk(id)).askId).toBe(ask.askId);
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
	});
});
