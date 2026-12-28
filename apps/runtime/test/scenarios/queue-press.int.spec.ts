// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One press, one message: a send that names its own id is never stored or run twice. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPairingLink, prismaPairingStore } from "../../src/host/auth/index.js";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	// Copilot takes no message while it works, so sending one now stops its turn.
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["copilot"], session: "success", stateDir: pl.fakeState });
	await pl.boot();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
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

function prompts(): string[] {
	try {
		return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}
const turnsWith = (key: string) => prompts().filter((line) => line.includes(key)).length;
const got = (key: string) =>
	eventually(async () => turnsWith(key), (n) => n >= 1, `the agent to get ${key}`, 20_000);
const quiet = () => new Promise((r) => setTimeout(r, 1_500));
const becomes = (id: string, status: string) =>
	eventually(
		async () => (await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } })).status,
		(s) => s === status,
		`thread ${id} to be ${status}`,
		20_000,
	);

type Answer = { state: "queued" | "sent" | "resumed"; messageId: string };
type Line = { messages: { messageId: string; text: string }[] };
const waiting = async (id: string) =>
	(await pl.api<Line>(`${threadPath(id)}/line`)).messages.map((m) => [m.messageId, m.text]);
const post = (id: string, text: string, messageId: string, mode: "queue" | "now" = "queue") =>
	pl.api<Answer>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode, messageId } });

/** A thread whose first turn is still running. */
async function working(harness = "opencode") {
	const key = word();
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-held ${key}`, harness },
	});
	await got(key);
	return { id, key };
}

/** A thread whose first turn has ended. */
async function finished() {
	const t = await working();
	release(t.key);
	await becomes(t.id, "completed");
	return t;
}

describe("the same id again", () => {
	it("while the message waits: one message, `queued` with the same id, then `sent` once it has gone", async () => {
		const t = await working();
		const [id, key] = [randomUUID(), word()];
		const text = `more ${key}`;

		expect(await post(t.id, text, id)).toEqual({ state: "queued", messageId: id });
		expect(await post(t.id, text, id)).toEqual({ state: "queued", messageId: id });
		expect(await waiting(t.id)).toEqual([[id, text]]);

		release(t.key);
		await got(key);
		expect(await post(t.id, text, id)).toEqual({ state: "sent", messageId: id });
		release(key);
		await becomes(t.id, "completed");
		expect(await post(t.id, text, id)).toEqual({ state: "sent", messageId: id });
		await quiet();
		expect(turnsWith(key)).toBe(1);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("twice at once while a turn runs: one message", async () => {
		const t = await working();
		const [id, key] = [randomUUID(), word()];
		const text = `more ${key}`;

		const both = await Promise.all([post(t.id, text, id), post(t.id, text, id)]);

		expect(both).toEqual([
			{ state: "queued", messageId: id },
			{ state: "queued", messageId: id },
		]);
		expect(await waiting(t.id)).toEqual([[id, text]]);
	});

	it.each(["one after the other", "at once"])("straight into a turn, sent %s: one turn", async (how) => {
		const t = await finished();
		const [id, key] = [randomUUID(), word()];
		const text = `again ${key}`;

		const answers =
			how === "at once"
				? await Promise.all([post(t.id, text, id), post(t.id, text, id)])
				: [await post(t.id, text, id), await post(t.id, text, id)];

		expect(answers.map((a) => a.messageId)).toEqual([id, id]);
		await got(key);
		release(key);
		await becomes(t.id, "completed");
		expect(await post(t.id, text, id)).toEqual({ state: "sent", messageId: id });
		await quiet();
		expect(turnsWith(key)).toBe(1);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("after a restart: still `sent`, and no second turn", async () => {
		const t = await finished();
		const [id, key] = [randomUUID(), word()];
		const text = `again ${key}`;
		await post(t.id, text, id);
		await got(key);
		release(key);
		await becomes(t.id, "completed");

		await pl.stop();
		await pl.boot();

		expect(await post(t.id, text, id)).toEqual({ state: "sent", messageId: id });
		await quiet();
		expect(turnsWith(key)).toBe(1);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("after a restart with the message still waiting: one message, `queued`, the same id", async () => {
		const t = await working();
		const [id, key] = [randomUUID(), word()];
		const text = `more ${key}`;
		await post(t.id, text, id);

		await pl.stop();
		await pl.boot();

		expect(await post(t.id, text, id)).toEqual({ state: "queued", messageId: id });
		expect(await waiting(t.id)).toEqual([[id, text]]);
		await quiet();
		expect(turnsWith(key)).toBe(0);
	});

	it("with Send now while the first still waits: it goes now, once", async () => {
		const t = await working("copilot");
		const [id, key] = [randomUUID(), word()];
		const text = `now ${key}`;
		await post(t.id, text, id);

		const pressed = await post(t.id, text, id, "now");

		expect(pressed.messageId).toBe(id);
		await got(key);
		expect((await post(t.id, text, id, "now")).messageId).toBe(id);
		await quiet();
		expect(turnsWith(key)).toBe(1);
		expect(await waiting(t.id)).toEqual([]);
	});
});

const answered = async (method: string, path: string, body?: unknown) => {
	const res = await pl.fetchAs(method, path, body);
	return [res.status, ((await res.json()) as { message?: string }).message];
};

describe("an id that is taken", () => {
	it("is refused on another thread, also at the same moment: one turn", async () => {
		const [one, two] = [await finished(), await finished()];
		const [messageId, key] = [randomUUID(), word()];
		const send = (id: string) =>
			answered("POST", `${threadPath(id)}/messages`, { text: `once ${key}`, mode: "queue", messageId });

		const answers = await Promise.all([send(one.id), send(two.id)]);

		expect(answers).toEqual([
			[202, undefined],
			[409, "Another thread already has a message with this id."],
		]);
		await got(key);
		await quiet();
		expect(turnsWith(key)).toBe(1);
	});

	it("is refused in words once its message was removed, and nothing is sent", async () => {
		const t = await working();
		const [messageId, key] = [randomUUID(), word()];
		await post(t.id, `gone ${key}`, messageId);
		await pl.api(`${threadPath(t.id)}/messages/${messageId}`, { method: "DELETE" });

		const again = await answered("POST", `${threadPath(t.id)}/messages`, { text: `gone ${key}`, mode: "queue", messageId });

		expect(again).toEqual([409, "This message was removed before the agent got it."]);
		release(t.key);
		await becomes(t.id, "completed");
		expect(turnsWith(key)).toBe(0);
	});

	it.each([
		{ may: "only view and answer", scopes: ["threads:read"], status: 403, sent: 0 },
		{ may: "start threads", scopes: ["threads:read", "threads:operate"], status: 202, sent: 1 },
	])("answers $status to a paired device that may $may and sends a scheduled run's waiting message now", async ({ scopes, status, sent }) => {
		const t = await working("copilot");
		const [messageId, key] = [randomUUID(), word()];
		await post(t.id, `later ${key}`, messageId);
		const db = await pl.prisma();
		const schedule = await db.schedule.create({
			data: { name: "nightly", brief: "Look.", recurrence: "{}", harness: "opencode", bindingsHash: "h", enabled: false },
		});
		await db.thread.update({ where: { id: t.id }, data: { scheduleId: schedule.id } });
		const link = await createPairingLink(prismaPairingStore(db), {
			label: "phone",
			scopes: scopes as never,
		});
		const headers = { "content-type": "application/json", origin: pl.url };
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers,
			body: JSON.stringify({ token: link.token, name: "phone" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";

		const res = await fetch(`${pl.url}/api${threadPath(t.id)}/messages`, {
			method: "POST",
			headers: { ...headers, cookie },
			body: JSON.stringify({ text: `later ${key}`, mode: "now", messageId }),
		});

		expect(res.status).toBe(status);
		await eventually(async () => turnsWith(key), (n) => n === sent, `${sent} turns with the message`);
		await quiet();
		expect(await waiting(t.id)).toEqual(sent ? [] : [[messageId, `later ${key}`]]);
		expect(turnsWith(key)).toBe(sent);
	});
});

describe("a change to a waiting message's text", () => {
	it("is refused when it leaves no text, files or not, and the message stays", async () => {
		const t = await working();
		const [messageId, key] = [randomUUID(), word()];
		await post(t.id, `kept ${key}`, messageId);

		const [status] = await answered("PATCH", `${threadPath(t.id)}/messages/${messageId}`, {
			text: "",
			attachments: [randomUUID()],
		});

		expect(status).toBe(400);
		expect(await waiting(t.id)).toEqual([[messageId, `kept ${key}`]]);
	});
});

describe("the same id sent to wait and to go now at the same moment", () => {
	it.each<["queue" | "now", "queue" | "now"]>([
		["queue", "now"],
		["now", "queue"],
	])("while a turn runs (%s first): one prompt, and it goes now rather than staying in line", async (one, two) => {
		const t = await working("copilot");
		const [id, key] = [randomUUID(), word()];
		const text = `now ${key}`;

		const answers = await Promise.all([post(t.id, text, id, one), post(t.id, text, id, two)]);

		expect(answers.map((a) => a.messageId)).toEqual([id, id]);
		// The first turn is never released: the message reaches the agent only by going now.
		await got(key);
		await quiet();
		expect(turnsWith(key)).toBe(1);
		expect(await waiting(t.id)).toEqual([]);
	});

	it.each<["queue" | "now", "queue" | "now"]>([
		["queue", "now"],
		["now", "queue"],
	])("to a finished thread (%s first): one prompt, nothing left in line", async (one, two) => {
		const t = await finished();
		const [id, key] = [randomUUID(), word()];
		const text = `now ${key}`;

		const answers = await Promise.all([post(t.id, text, id, one), post(t.id, text, id, two)]);

		expect(answers.map((a) => a.messageId)).toEqual([id, id]);
		await got(key);
		release(key);
		await becomes(t.id, "completed");
		await quiet();
		expect(turnsWith(key)).toBe(1);
		expect(await waiting(t.id)).toEqual([]);
	});
});

describe("the same id on another thread", () => {
	it.each(["queue", "now"] as const)("is refused with 409 (mode %s), and nothing is stored", async (mode) => {
		const [first, other] = [await working(), await working()];
		const [id, key, elsewhere] = [randomUUID(), word(), word()];
		await post(first.id, `mine ${key}`, id);

		const res = await pl.fetchAs("POST", `${threadPath(other.id)}/messages`, { text: `theirs ${elsewhere}`, mode, messageId: id });

		expect([res.status, ((await res.json()) as { message?: string }).message]).toEqual([
			409,
			"Another thread already has a message with this id.",
		]);
		expect(await waiting(other.id)).toEqual([]);
		expect(await waiting(first.id)).toEqual([[id, `mine ${key}`]]);
		await quiet();
		expect(turnsWith(elsewhere)).toBe(0);
	});
});

describe("the same id again with the preview off", () => {
	beforeAll(() => pl.api("/previews/message-queue", { method: "PUT", body: { on: false } }));
	afterAll(() => pl.api("/previews/message-queue", { method: "PUT", body: { on: true } }));

	/** The agent went on working: `count` more steps than the thread's record had. */
	async function worked(id: string, count: number) {
		const db = await pl.prisma();
		const last = await db.threadEvent.findFirstOrThrow({
			where: { threadId: id },
			orderBy: { ordinal: "desc" },
		});
		const step = { kind: "agent_step", runId: id, branchId: last.branchId, path: [], label: null, toolCalls: [] };
		await db.threadEvent.createMany({
			data: Array.from({ length: count }, (_, n) => {
				const seq = last.seq + 1 + n;
				const event = { ...step, seq, ts: new Date().toISOString(), text: `step ${n}` };
				return { threadId: id, branchId: last.branchId, seq, event: JSON.stringify(event) };
			}),
		});
	}

	it("after a restart, a later message and 600 more events: `sent`, one turn, and a new id still goes", async () => {
		const t = await finished();
		const [id, key, later, after] = [randomUUID(), word(), word(), word()];
		const text = `again ${key}`;
		for (const [said, name, messageId] of [
			[text, key, id],
			[`then ${later}`, later, randomUUID()],
		] as const) {
			await post(t.id, said, messageId);
			await got(name);
			release(name);
			await becomes(t.id, "completed");
		}
		await worked(t.id, 600);

		await pl.stop();
		await pl.boot();

		expect(await post(t.id, text, id)).toEqual({ state: "sent", messageId: id });
		await quiet();
		expect(turnsWith(key)).toBe(1);

		await post(t.id, `new ${after}`, randomUUID());
		await got(after);
		expect(turnsWith(after)).toBe(1);
		expect(await post(t.id, text, id)).toEqual({ state: "sent", messageId: id });
		await quiet();
		expect(turnsWith(key)).toBe(1);
	});
});
