// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createPairingLink, DEVICE_SCOPES, prismaPairingStore } from "@prismalens/auth";
import { ASK_REFUSAL, type CanonicalEvent, type PendingAsk } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const pl = new ScenarioApp({ mcp: true });
let am: FakeAlertmanager;
let device = "";

beforeAll(async () => {
	am = await startFakeAlertmanager();
	await pl.boot();
	// OpenCode: Claude Code and Codex ask through their own question tool instead.
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
	device = await pairDevice();
}, 60_000);

afterAll(async () => {
	await am.close();
	await pl.dispose();
});

/** A second device paired to view, answer and operate, without `admin:access`. */
async function pairDevice(): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "phone",
		scopes: DEVICE_SCOPES,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "phone" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] ?? "";
}

const asDevice = (path: string, body?: unknown) =>
	fetch(`${pl.url}/api${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers: { "content-type": "application/json", origin: pl.url, cookie: device },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});

async function events(threadId: string): Promise<CanonicalEvent[]> {
	const page = await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(threadId)}/events?limit=200`);
	return page.events;
}

const said = async (threadId: string) =>
	(await events(threadId)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");

const completed = (threadId: string) =>
	eventually(
		async () => (await pl.investigation(threadId)).status,
		(s) => s === "completed",
		"the turn ends",
		60_000,
	);

async function startThread(service: string, session: string): Promise<string> {
	const id = await launchThread(service, session);
	await completed(id);
	return id;
}

/** A started thread whose first turn may still be running. */
async function launchThread(service: string, session: string): Promise<string> {
	await pl.serviceWithRepo(service);
	const alert = am.fire({
		labels: { alertname: `${service}Slow fake-session:${session}`, service, severity: "medium" },
		annotations: { summary: `${service} latency` },
	});
	await am.post(pl.webhookUrl, pl.webhookToken);
	const [incident] = await eventually(
		() => pl.incidentFor(alert.fingerprint),
		(found) => found.length === 1,
		"an incident carrying the alert",
	);
	if (!incident) throw new Error("no incident");
	await pl.api(`/incidents/${incident.id}/investigate`, {
		method: "POST",
		body: { accessLevel: "supervised" },
	});
	const [run] = await eventually(
		() => pl.investigations(incident.id),
		(runs) => runs.length === 1,
		"the run started",
	);
	if (!run) throw new Error("no run");
	return run.id;
}

/** The pending asks of one thread, as the paired device reads them. */
async function pendingFor(threadId: string): Promise<PendingAsk[]> {
	const res = await asDevice("/threads/asks");
	expect(res.status).toBe(200);
	const body = (await res.json()) as { asks: { ask: PendingAsk; ended?: boolean }[] };
	return body.asks.filter((a) => a.ask.threadId === threadId && !a.ended).map((a) => a.ask);
}

const PROMPT = `${"Which of these should happen next? ".repeat(30)}END-OF-PROMPT`;

async function ask(threadId: string): Promise<string> {
	const pending = await eventually(
		async () => (await pendingFor(threadId)).find((item) => item.kind === "question"),
		(item) => !!item,
		"the agent's pl_ask_user call",
	);
	if (!pending) throw new Error("No question");
	return pending.askId;
}

const reply = {
	answer: { kind: "question", answers: { q1: { options: ["o1", "o3"], other: "after the deploy freeze" } } },
} as const;

describe("A paired device answers pl_ask_user (#1365)", () => {
	it("Given a long question opened during one thread's turn, When an entitled paired device answers with choices and free text after a delay, Then that thread hears it exactly once, a second reply is refused and another thread is untouched", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const target = await launchThread("atlas", `ask-user-held ${hold}`);
		const decoy = await startThread("orion", "ask-user");
		const decoyAsk = await ask(decoy);
		const decoyBefore = (await pendingFor(decoy)).map((a) => a.askId);
		expect(decoyBefore).toContain(decoyAsk);
		// The target's turn has made its tool call and now holds.
		await eventually(
			() => events(target),
			(all) => all.some((e) => e.kind === "tool_result"),
			"the target's turn under way",
			60_000,
		);
		const askId = await ask(target);
		expect((await pl.investigation(target)).status).toBe("running");

		expect(PROMPT.length).toBeGreaterThan(500);
		const pending = (await pendingFor(target)).find((a) => a.askId === askId);
		releaseRun(hold, pl.fakeState);
		expect.soft(pending?.requiresHost).toBe(false);
		expect(pending?.title).toBe(PROMPT.slice(0, 500));
		expect(pending?.questions?.[0]?.prompt).toBe(PROMPT);
		expect(pending?.questions?.[0]?.multiSelect).toBe(true);

		await completed(target);
		// The event carries no turn id: its place between the turn's input and end is the link.
		const turn = (await events(target)).filter((e) => ["turn_input", "ask_opened", "branch_done"].includes(e.kind));
		expect(turn.map((e) => e.kind)).toEqual(["turn_input", "ask_opened", "branch_done"]);
		const opened = turn[1]?.kind === "ask_opened" ? turn[1].ask : undefined;
		expect({ askId: opened?.askId, threadId: opened?.threadId, prompt: opened?.questions?.[0]?.prompt }).toEqual({
			askId,
			threadId: target,
			prompt: PROMPT,
		});
		// Twenty simulated minutes, inside the question's thirty-minute wait. Date stays ahead until the
		// continuation ends: its job is queued after the reply, and a restored clock would not claim it yet.
		vi.useFakeTimers({ toFake: ["Date"], now: new Date(), shouldAdvanceTime: true });
		try {
			vi.setSystemTime(Date.now() + 20 * 60_000);
			const answered = await asDevice(`${threadPath(target)}/asks/${askId}`, reply);
			expect({ status: answered.status, body: await answered.json() }).toEqual({
				status: 200,
				body: { outcome: "answered" },
			});
			const duplicate = await asDevice(`${threadPath(target)}/asks/${askId}`, reply);
			expect(duplicate.status).toBe(409);

			const heard = await eventually(() => said(target), (t) => t.includes("Heard:"), "the agent hears", 60_000);
			await completed(target);
			expect(heard.slice(heard.indexOf("Heard:")).trimEnd()).toBe(
				`Heard: The user answered your question (pl_ask_user):\n- ${PROMPT} → Roll back; Add a test; Other: after the deploy freeze`,
			);
			expect((await said(target)).split("Heard:")).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}

		expect((await pendingFor(decoy)).map((a) => a.askId)).toEqual(decoyBefore);
		expect(await said(decoy)).not.toContain("Heard");
	});

	it("rejects malformed choices and delivers a valid reply to the same question", async () => {
		const thread = await startThread("choices", "ask-user");
		const askId = await ask(thread);
		const path = `${threadPath(thread)}/asks/${askId}`;
		const invalid = [
			{}, { q1: { options: [] } }, { unknown: { options: ["o1"] } },
			{ q1: { options: ["unknown"] } }, { q1: { options: ["o1", "o2"] } },
			{ q1: { options: ["o1"], other: "extra" } },
		];
		const statuses: number[] = [];
		for (const answers of invalid) {
			const response = await asDevice(path, { answer: { kind: "question", answers } });
			statuses.push(response.status);
		}
		expect(statuses).toEqual(invalid.map(() => 400));
		expect((await pendingFor(thread)).map((item) => item.askId)).toEqual([askId]);
		const valid = await asDevice(path, { answer: { kind: "question", answers: { q1: { options: ["o2"] } } } });
		expect({ status: valid.status, body: await valid.json() }).toEqual({ status: 200, body: { outcome: "answered" } });
		const heard = await eventually(() => said(thread), (text) => text.includes("Heard:"), "the corrected answer", 60_000);
		expect(heard).toContain("Roll back d37d888, or restore the index by hand? → Restore the index");
	});

	it("accepts an explicit decline on a required question", async () => {
		const thread = await startThread("decline", "ask-user");
		const askId = await ask(thread);
		const decline = await asDevice(`${threadPath(thread)}/asks/${askId}`, { answer: { kind: "decline" } });
		expect(decline.status).toBe(200);
		expect(await decline.json()).toEqual({ outcome: "declined" });
	});

	it("Given a pending question, When a run's bearer answers, Then it is refused and the question still waits", async () => {
		const thread = await startThread("delta", "ask-user");
		const askId = await ask(thread);
		const { AskForbidden } = await import("../../src/modules/asks/asks.contract.js");
		await expect(
			(await pl.asks()).answer(thread, askId, { ...reply.answer, answers: { q1: { options: ["o1"] } } }, { host: true, via: "run" }),
		).rejects.toThrow(new AskForbidden(ASK_REFUSAL.run));
		expect((await pendingFor(thread)).map((a) => a.askId)).toContain(askId);
	});

	it("Given a pending secret request, When a paired device sends a value, Then it gets 403 and the request still waits", async () => {
		const thread = await startThread("vault", "secret");
		const [secret] = (await pendingFor(thread)).filter((a) => a.kind === "secret");
		if (!secret) throw new Error("no secret request");
		expect(secret.requiresHost).toBe(true);
		const res = await asDevice(`${threadPath(thread)}/secrets/${secret.askId}`, { value: "tok-9q" });
		expect(res.status).toBe(403);
		expect((await pendingFor(thread)).map((a) => a.askId)).toEqual([secret.askId]);
	});
});
