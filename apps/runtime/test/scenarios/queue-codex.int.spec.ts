// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message that reaches Codex while it works, which never says it read one, through the running app. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPairingLink, prismaPairingStore } from "../../src/host/auth/index.js";
import type { ThreadLine } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
const { thread, call } = threadKit(pl);
const installed = (binaries: string[], version?: string, session = "success") =>
	installFakeAgent(join(pl.workspace, "harness-bin"), {
		binaries,
		session,
		stateDir: pl.fakeState,
		mcp: true,
		...(version ? { version } : {}),
	});
/** The Codex that ships. */
const codexIs = (version = "0.172.0") => {
	installed(["codex"], version);
};

beforeAll(async () => {
	// Its modes are read when a session opens, before any prompt names a script.
	installed(["codex-acp"], undefined, "codex");
	codexIs();
	setFakeCapability("steering", true, pl.fakeState);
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
afterEach(() => {
	release(...made.splice(0));
	setFakeCapability("steerNoTurn", false, pl.fakeState);
});

type Wire = { prompt: { text?: string }[] };
function wired(file: string): string[] {
	try {
		return readFileSync(join(pl.fakeState, file), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => (JSON.parse(l) as Wire).prompt.map((p) => p.text ?? "").join(""));
	} catch {
		return [];
	}
}
const prompts = (key: string) => wired("prompts.jsonl").filter((t) => t.includes(key));
const steers = (key: string) => wired("steers.jsonl").filter((t) => t.includes(key));
const got = (what: () => string[], label: string, times = 1) =>
	eventually(async () => what().length, (n) => n >= times, `the agent to get ${label}`, 20_000);
const quiet = (ms = 2_000) => new Promise((r) => setTimeout(r, ms));
const row = async (id: string) => (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 30_000);

const lineOf = (id: string) => pl.api<ThreadLine>(`${threadPath(id)}/line`);
const lineWhen = (id: string, what: (l: ThreadLine) => boolean, label: string) =>
	eventually(() => lineOf(id), what, label, 30_000);
const post = (id: string, body: Record<string, unknown>) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { mode: "queue", ...body } });
const sendNow = (id: string, text: string) => post(id, { text, mode: "now", keepWork: true });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
type Stored = { kind: string; text?: string; messageId?: string; midTurn?: boolean; wentOn?: boolean };
const eventsOf = async (id: string) => (await pl.api<{ events: Stored[] }>(`${threadPath(id)}/events?limit=200`)).events;
const shown = async (id: string, text: string) =>
	(await eventsOf(id))
		.filter((e) => e.kind === "operator_message" && e.text === text)
		.map((e) => [e.messageId, e.midTurn, e.wentOn]);
const again = async (id: string, messageId: string, cookie?: string) => {
	const path = `${threadPath(id)}/messages/${messageId}/again`;
	const res = cookie
		? await fetch(`${pl.url}/api${path}`, { method: "POST", headers: { "content-type": "application/json", origin: pl.url, cookie }, body: "{}" })
		: await pl.fetchAs("POST", path, {});
	const body = (await res.json()) as { code?: string; message?: string; messageId?: string };
	return { status: res.status, ...body };
};
const SETTLED = { status: 409, code: "ALREADY_SETTLED", message: "This message was already sent again or dismissed" };

async function working(session = "queue-codex", harness = "codex", takes = true) {
	const key = word();
	const text = `Look at the pool fake-session:${session} ${key}`;
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text, harness, accessLevel: "full-access" },
	});
	await got(() => prompts(key), key);
	await eventually(async () => (await eventsOf(id)).some((e) => e.kind === "agent_step"), Boolean, "the command to run", 20_000);
	if (takes) await lineWhen(id, (l) => l.takesNow === true, "the turn to take messages");
	return { id, key, opening: text };
}
/** A message pressed while the command ran, after which Codex went on; the turn has ended. */
async function wentOn() {
	const t = await working();
	const key = word();
	const text = `alpha ${key}`;
	const { messageId } = await sendNow(t.id, text);
	await got(() => steers(key), key);
	await quiet(500);
	release(t.key);
	await becomes(t.id, "completed");
	await quiet();
	return { ...t, word: key, text, messageId };
}

describe("Send now while Codex runs a command", () => {
	it("stays sent and not read through the command's end and more words, then shows once where Codex went on", async () => {
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => steers(key), key);
		await quiet(500);
		release(t.key);
		await quiet(2_500);

		expect((await lineOf(t.id)).handed?.map((m) => [m.messageId, m.why.text])).toEqual([[messageId, "Sent, not read yet"]]);
		expect(await shown(t.id, text)).toEqual([]);

		await lineWhen(t.id, (l) => !l.handed, "the handed row to go");
		await becomes(t.id, "completed");
		await quiet();

		expect(await shown(t.id, text)).toEqual([[messageId, true, true]]);
		expect((await lineOf(t.id)).unsure).toBeUndefined();
		expect([steers(key).length, prompts(key)]).toEqual([1, []]);
	});

	it("takes two in the order pressed, each shown once", async () => {
		const t = await working();
		const [a, b] = [word(), word()];
		const first = await sendNow(t.id, `first ${a}`);
		const second = await sendNow(t.id, `second ${b}`);
		await got(() => steers(b), b);
		await quiet(500);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();

		expect(wired("steers.jsonl").filter((p) => p.includes(a) || p.includes(b)).map((p) => p.split("\n").at(-1))).toEqual([`first ${a}`, `second ${b}`]);
		expect([await shown(t.id, `first ${a}`), await shown(t.id, `second ${b}`)]).toEqual([
			[[first.messageId, true, true]],
			[[second.messageId, true, true]],
		]);
	});

	it("waits again when Codex says its turn was over, and starts the next one, once", async () => {
		setFakeCapability("steerNoTurn", true, pl.fakeState);
		const t = await working();
		const key = word();
		await sendNow(t.id, `alpha ${key}`);
		await got(() => steers(key), key);
		await quiet(500);
		release(t.key);
		await got(() => prompts(key), key);
		await becomes(t.id, "completed");
		await quiet();

		expect(prompts(key)).toEqual([`alpha ${key}`]);
		expect((await lineOf(t.id)).unsure).toBeUndefined();
		expect(await shown(t.id, `alpha ${key}`)).toHaveLength(1);
	});

	it("on Codex older than 0.172.0 stops the turn", async () => {
		codexIs("0.171.9");
		try {
			const t = await working("queue-codex-quiet", "codex", false);
			const key = word();
			expect((await lineOf(t.id)).takesNow).toBeUndefined();

			await post(t.id, { text: `alpha ${key}`, mode: "now" });
			await got(() => prompts(key), key);

			expect([steers(key), prompts(key)]).toEqual([[], [`alpha ${key}`]]);
		} finally {
			codexIs();
		}
	});

	it("leaves another thread's message, handed and not read, waiting when the person presses Stop", async () => {
		const t = await working("queue-codex-quiet");
		const from = await thread("Sender", { accessLevel: "full-access" });
		await (await pl.prisma()).threadMessage.create({
			data: { rootId: from, fromId: t.id, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
		});
		const key = word();
		const text = `theirs ${key}`;
		const answer = await call(from, "pl_thread_send", { to: t.id, text, mode: "steer", requestId: randomUUID() });
		expect(answer.isError, answer.text).toBe(false);
		await got(() => steers(key), key);
		await quiet(500);
		expect([(await row(t.id)).status, (await lineOf(t.id)).handed?.length]).toEqual(["running", 1]);

		await stop(t.id);
		await becomes(t.id, "cancelled");
		await quiet();

		const line = await lineOf(t.id);
		expect([(await row(t.id)).status, line.paused?.cause, line.messages.map((m) => m.text)]).toEqual(["cancelled", "stop", [text]]);
		expect([line.handed, prompts(key)]).toEqual([undefined, []]);
	});
});

describe("a turn that ends before Codex goes on", () => {
	it("leaves the message waiting, held until Continue, when stopped; Continue sends it once", async () => {
		const t = await working("queue-codex-quiet");
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => steers(key), key);
		await quiet(500);

		await stop(t.id);
		await becomes(t.id, "cancelled");
		await quiet();

		const line = await lineOf(t.id);
		expect([line.messages.map((m) => m.messageId), line.paused?.cause]).toEqual([[messageId], "stop"]);
		expect([line.unsure, line.handed, prompts(key), await shown(t.id, text)]).toEqual([undefined, undefined, [], []]);

		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST", body: { since: line.paused?.since } });
		await got(() => prompts(key), key);
		await becomes(t.id, "completed");
		await quiet();
		expect(prompts(key)).toEqual([text]);
		expect(await shown(t.id, text)).toHaveLength(1);
	});

	it("may not have been read when stopped after a finished request, and is never sent by itself", async () => {
		const t = await working("queue-codex-used");
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => steers(key), key);
		await quiet(500);
		release(t.key);
		await quiet(1_500);

		await stop(t.id);
		await becomes(t.id, "cancelled");
		const line = await lineWhen(t.id, (l) => !!l.unsure, "the unsure row");
		await quiet();

		expect(line.unsure?.map((u) => [u.messageId, u.why.code, u.can])).toEqual([[messageId, "stopped", ["send_again", "dismiss"]]]);
		expect([line.messages, prompts(key), await shown(t.id, text)]).toEqual([[], [], [[messageId, true, undefined]]]);
	});

	it("may not have been read when the turn ends by itself", async () => {
		const t = await working("queue-codex-quiet");
		const key = word();
		const { messageId } = await sendNow(t.id, `alpha ${key}`);
		await got(() => steers(key), key);
		await quiet(500);
		release(t.key);
		await becomes(t.id, "completed");
		const line = await lineWhen(t.id, (l) => !!l.unsure, "the unsure row");

		expect(line.unsure?.map((u) => [u.messageId, u.why.code, u.can])).toEqual([[messageId, "no_sign", ["send_again", "dismiss"]]]);
		expect(prompts(key)).toEqual([]);
	});
});

/** Starts a turn on an idle thread that holds until released. */
async function idleBusy(id: string) {
	const key = word();
	await post(id, { text: `PL-BUSY ${key}` });
	await got(() => prompts(key), key);
	await becomes(id, "running");
	return key;
}

describe("Send again for a message Codex went on after", () => {
	it("sends one copy, leaves the first where it is, and refuses a second press", async () => {
		const m = await wentOn();

		expect((await lineOf(m.id)).sentAgain).toBeUndefined();

		const first = await again(m.id, m.messageId);
		await got(() => prompts(m.word), m.word);
		await quiet();
		expect((await lineOf(m.id)).sentAgain).toEqual([m.messageId]);
		const second = await again(m.id, m.messageId);

		expect([first.status, typeof first.messageId, first.messageId !== m.messageId]).toEqual([200, "string", true]);
		expect({ status: second.status, code: second.code, message: second.message }).toEqual(SETTLED);
		expect(prompts(m.word)).toEqual([m.text]);
		expect((await shown(m.id, m.text)).map((e) => e[0])).toEqual([m.messageId, first.messageId]);
	});

	it("keeps saying which were sent again with the preview off and nothing waiting", async () => {
		const m = await wentOn();
		await again(m.id, m.messageId);
		await got(() => prompts(m.word), m.word);
		await becomes(m.id, "completed");
		await quiet();

		await pl.api("/previews/message-queue", { method: "PUT", body: { on: false } });
		try {
			const line = await lineOf(m.id);
			expect([line.messages, line.sentAgain]).toEqual([[], [m.messageId]]);
		} finally {
			await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
		}
	});

	it("pressed twice at once sends one copy", async () => {
		const m = await wentOn();

		const both = await Promise.all([again(m.id, m.messageId), again(m.id, m.messageId)]);
		await got(() => prompts(m.word), m.word);
		await quiet();

		expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
		expect(prompts(m.word)).toHaveLength(1);
	});

	it("puts the copy before what waits", async () => {
		const m = await wentOn();
		const busy = await idleBusy(m.id);
		const later = word();
		await post(m.id, { text: `later ${later}` });

		const res = await again(m.id, m.messageId);

		expect(res.status).toBe(200);
		expect((await lineOf(m.id)).messages.map((x) => x.text)).toEqual([m.text, `later ${later}`]);
		release(busy);
	});

	it("is refused for an ordinary message", async () => {
		const m = await wentOn();
		const plain = word();
		await post(m.id, { text: `plain ${plain}` });
		await got(() => prompts(plain), plain);
		await becomes(m.id, "completed");
		const [[messageId]] = await shown(m.id, `plain ${plain}`);
		expect(messageId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));

		const res = await again(m.id, messageId as string);
		await quiet();

		expect({ status: res.status, code: res.code, message: res.message }).toEqual(SETTLED);
		expect(prompts(plain)).toHaveLength(1);
	});

	it("is refused for another thread's message", async () => {
		const t = await working();
		const from = await thread("Sender", { accessLevel: "full-access" });
		await (await pl.prisma()).threadMessage.create({
			data: { rootId: from, fromId: t.id, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
		});
		const key = word();
		const answer = await call(from, "pl_thread_send", { to: t.id, text: `theirs ${key}`, mode: "steer", requestId: randomUUID() });
		expect(answer.isError, answer.text).toBe(false);
		await got(() => steers(key), key);
		await quiet(500);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();
		const [sent] = (await eventsOf(t.id)).filter((e) => e.kind === "operator_message" && e.wentOn);

		const res = await again(t.id, sent.messageId as string);
		await quiet();

		expect({ status: res.status, code: res.code, message: res.message }).toEqual(SETTLED);
		expect(prompts(key)).toEqual([]);
	});

	it("is refused for a message Claude Code read", async () => {
		const t = await working("queue-steer", "claude-code");
		const key = word();
		const { messageId } = await sendNow(t.id, `alpha ${key}`);
		await got(() => steers(key), key);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();
		expect(await shown(t.id, `alpha ${key}`)).toEqual([[messageId, true, undefined]]);

		const res = await again(t.id, messageId);
		await quiet();

		expect({ status: res.status, code: res.code, message: res.message }).toEqual(SETTLED);
		expect(prompts(key)).toEqual([]);
	});

	it("is refused to a device that may only read", async () => {
		const m = await wentOn();
		const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "phone", scopes: ["threads:read"] as never });
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url },
			body: JSON.stringify({ token: link.token, name: "phone" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";

		const res = await again(m.id, m.messageId, cookie);
		await quiet();

		expect(res.status).toBe(403);
		expect(prompts(m.word)).toEqual([]);
	});
});
