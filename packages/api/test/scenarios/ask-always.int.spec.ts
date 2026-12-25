// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Allowance, CanonicalEvent, OpenThread } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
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

const asksOf = (all: CanonicalEvent[]) =>
	all.flatMap((e) => (e.kind === "permission_ask" ? [e] : []));

/** The thread's asks once it has `n` of them. */
const askNumber = async (id: string, n: number) => {
	const asks = await eventually(
		async () => asksOf(await events(id)),
		(all) => all.length >= n,
		`ask ${n}`,
		30_000,
	);
	const ask = asks[n - 1];
	if (!ask) throw new Error(`no ask ${n}`);
	return ask;
};

const start = async (repositoryId: string) =>
	(
		await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId },
				text: "fake-session:ask-again Run the tests",
				accessLevel: "supervised",
			},
		})
	).investigationId;

const answer = (id: string, askId: string, body: object) =>
	pl.api(`${threadPath(id)}/asks/${askId}`, {
		method: "POST",
		body: { answer: { kind: "permission", ...body } },
	});

const saidIn = (all: CanonicalEvent[]) =>
	all.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");

/** The record once the agent said `words` and its turn ended. */
const finished = async (id: string, words: string) => {
	await eventually(
		() => events(id),
		(all) => saidIn(all).includes(words),
		`the agent says "${words}"`,
		30_000,
	);
	await eventually(
		() => pl.api<{ status: string }>(threadPath(id)),
		(t) => t.status === "completed",
		"the turn to end",
		30_000,
	);
	return events(id);
};

describe("Walk: a person always allows a command of an agent that offers no standing yes", () => {
	it("Given a project's thread, When the person always allows its test command, Then the agent hears one yes, the next test runs unasked, anything else still asks, and another project is not covered", async () => {
		const project = await pl.projectWithRepo("always-here");
		const id = await start(project.id);
		const first = await askNumber(id, 1);
		expect(first).toMatchObject({
			allow: { kind: "command", rule: "pnpm test", label: "pnpm test" },
			says: "Run the cart tests",
		});
		await answer(id, first.askId, { decision: "approve", scope: "always" });
		expect(saidIn(await finished(id, "The cart tests ran."))).toContain("Permission reply: once.");

		const listed = await pl.api<Allowance[]>("/allowances");
		expect(listed.map(({ kind, rule, place }) => ({ kind, rule, place }))).toEqual([
			{
				kind: "command",
				rule: "pnpm test",
				place: { kind: "project", id: project.id, name: "repo-always-here" },
			},
		]);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Again" } });
		const second = await askNumber(id, 2);
		expect(second.detail).toBe("pnpm publish");
		await answer(id, second.askId, { decision: "deny" });

		const elsewhere = await start((await pl.projectWithRepo("always-there")).id);
		expect((await askNumber(elsewhere, 1)).detail).toBe("pnpm test cart");
		await pl.api(`${threadPath(elsewhere)}/cancel`, { method: "POST" });
	});

	it("Given a command always allowed, When the person takes it back while the thread is open, Then the next one asks, and the thread opens at its end unless a link names an item", async () => {
		const project = await pl.projectWithRepo("taken-back");
		const id = await start(project.id);
		await answer(id, (await askNumber(id, 1)).askId, { decision: "approve", scope: "always" });
		await finished(id, "The cart tests ran.");
		const mine = (await pl.api<Allowance[]>("/allowances")).find((a) => a.place.id === project.id);
		const left = await pl.api<Allowance[]>(`/allowances/${mine?.id}`, { method: "DELETE" });
		expect(left.filter((a) => a.place.id === project.id)).toEqual([]);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Again" } });
		const next = await askNumber(id, 2);
		expect(next.detail).toBe("pnpm test checkout");

		const [first] = await events(id);
		const opening = `${first?.branchId}:${first?.seq}`;
		const window = (query: string) =>
			pl.api<OpenThread>(`${threadPath(id)}/window?at=${opening}${query}`);
		const back = await window("&position=unread");
		expect(back.landing).toBeNull();
		expect(back.state.openAsks.map((a) => a.askId)).toEqual([next.askId]);
		expect((await window("")).landing).toBe(opening);
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
	});
});
