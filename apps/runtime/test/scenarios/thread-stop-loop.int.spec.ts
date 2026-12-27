// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Two Full access threads message each other: a person's Stop on either one holds, with the message queue on or off. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp({ mcp: true });
const { call } = threadKit(pl);
const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });

beforeAll(async () => {
	await pl.boot();
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const made: string[] = [];
const word = () => {
	const key = `w-${randomUUID().slice(0, 8)}`;
	made.push(key);
	return key;
};
const release = (...keys: string[]) => {
	for (const key of keys) releaseRun(key, pl.fakeState);
};
afterEach(() => release(...made.splice(0)));

/** How many prompts the agents got that carry `key`. */
function prompted(key: string): number {
	try {
		return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8").split("\n").filter((l) => l.includes(key)).length;
	} catch {
		return 0;
	}
}
const quiet = () => new Promise((r) => setTimeout(r, 2_500));
const statusOf = async (id: string) => (await pl.thread(id)).status;
const becomes = (id: string, status: string) =>
	eventually(() => statusOf(id), (s) => s === status, `thread ${id} to be ${status}`, 20_000);
type Line = { paused: { cause: string } | null; messages: { text: string }[] };
const lineOf = async (id: string) => {
	const line = await pl.api<Line>(`${threadPath(id)}/line`);
	return [line.paused?.cause ?? null, line.messages.map((m) => m.text)];
};
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
/** How the record of the message with these words stands. */
const stateOf = async (text: string) =>
	(await (await pl.prisma()).threadMessage.findMany({ where: { text }, select: { state: true } })).map((m) => m.state);

/** A Full access thread whose first turn is held. */
async function held() {
	const key = word();
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-held ${key}`, harness: "opencode", accessLevel: "full-access" },
	});
	await eventually(async () => prompted(key), (n) => n > 0, "the first prompt", 20_000);
	return { id, key };
}

/** Two held threads that may read and message each other. */
async function pair() {
	const [a, b] = [await held(), await held()];
	const prisma = await pl.prisma();
	for (const [from, to] of [[a.id, b.id], [b.id, a.id]] as const)
		await prisma.threadMessage.create({
			data: { rootId: from, fromId: from, toId: to, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
		});
	return { a, b };
}

/** A message with words of its own, sent by one thread's agent to the other. */
async function send(from: string, to: string) {
	const key = word();
	const text = `ping ${key}`;
	const answer = await call(from, "pl_thread_send", { to, text, requestId: randomUUID() });
	expect(answer.isError, answer.text).toBe(false);
	return { key, text };
}

describe.each([false, true])("two threads messaging each other, message queue on: %s", (on) => {
	beforeAll(async () => {
		await preview(on);
	});

	it("Stop on the receiver: neither a message on its way nor a later one starts it again", async () => {
		const { a, b } = await pair();
		const early = await send(a.id, b.id);
		expect([await statusOf(b.id), prompted(early.key)]).toEqual(["running", 0]);
		expect(await stateOf(early.text)).toEqual(["delivered"]);

		await stop(b.id);
		await becomes(b.id, "cancelled");
		await quiet();
		const late = await send(a.id, b.id);
		release(early.key, late.key);
		await quiet();

		expect([await statusOf(b.id), prompted(early.key), prompted(late.key)]).toEqual(["cancelled", 0, 0]);
		// Queue on: both wait in the line. Off: the run had the first and ended unread, so its record waits.
		expect(await lineOf(b.id)).toEqual(["stop", on ? [early.text, late.text] : [late.text]]);
		expect([await stateOf(early.text), await stateOf(late.text)]).toEqual([[on ? "delivered" : "queued"], ["delivered"]]);
	});

	it("Stop on the sender: the other one gets what was sent, and nothing it sends starts the sender again", async () => {
		const { a, b } = await pair();
		const sent = await send(a.id, b.id);
		const early = await send(b.id, a.id);
		release(sent.key);

		await stop(a.id);
		await becomes(a.id, "cancelled");
		await quiet();
		const late = await send(b.id, a.id);
		release(early.key, late.key, b.key);
		await becomes(b.id, "completed");
		await quiet();

		expect([await statusOf(b.id), prompted(sent.key)]).toEqual(["completed", 1]);
		expect([await statusOf(a.id), prompted(early.key), prompted(late.key)]).toEqual(["cancelled", 0, 0]);
		expect(await lineOf(a.id)).toEqual(["stop", on ? [early.text, late.text] : [late.text]]);
		expect([await stateOf(early.text), await stateOf(late.text)]).toEqual([[on ? "delivered" : "queued"], ["delivered"]]);
	});
});
