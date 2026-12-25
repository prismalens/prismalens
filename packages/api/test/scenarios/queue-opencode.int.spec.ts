// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message that reaches OpenCode while it works, which never says it read one, through the running app. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadLine } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
/** The OpenCode that ships takes a second prompt; 2.x takes steering and refuses one. */
const opencodeIs = (version = "1.19.6") => {
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["opencode"], version, session: "success", stateDir: pl.fakeState, mcp: true });
	setFakeCapability("steering", version.startsWith("2."), pl.fakeState);
};

beforeAll(async () => {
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
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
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

async function working(session = "queue-opencode", takes = true) {
	const key = word();
	const text = `Look at the pool fake-session:${session} ${key}`;
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text, harness: "opencode", accessLevel: "full-access" },
	});
	await got(() => prompts(key), key);
	await eventually(async () => (await eventsOf(id)).some((e) => e.kind === "agent_step"), Boolean, "the command to run", 20_000);
	if (takes) await lineWhen(id, (l) => l.takesNow === true, "the turn to take messages");
	return { id, key, opening: text };
}
const KEPT = "OpenCode kept this and may read it with your next message";

describe.each([
	{ way: "a second prompt", version: "1.19.6", wentIn: prompts, other: steers },
	{ way: "steering", version: "2.6.7", wentIn: steers, other: prompts },
])("Send now while OpenCode $version runs a command, by $way", ({ version, wentIn, other }) => {
	beforeAll(() => opencodeIs(version));
	afterAll(() => opencodeIs());

	it("stays sent and not read through the command's end and more words, then shows once where OpenCode went on", async () => {
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => wentIn(key), key);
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
		expect([wentIn(key).length, other(key)]).toEqual([1, []]);
	});

	it("takes two in the order pressed, each shown once", async () => {
		const t = await working();
		const [a, b] = [word(), word()];
		const first = await sendNow(t.id, `first ${a}`);
		const second = await sendNow(t.id, `second ${b}`);
		await got(() => wentIn(b), b);
		await quiet(500);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();

		expect([...wentIn(a), ...wentIn(b)].map((p) => p.split("\n").at(-1))).toEqual([`first ${a}`, `second ${b}`]);
		expect([await shown(t.id, `first ${a}`), await shown(t.id, `second ${b}`)]).toEqual([
			[[first.messageId, true, true]],
			[[second.messageId, true, true]],
		]);
	});
});

describe("Send now on OpenCode older than 1.19.6", () => {
	beforeAll(() => opencodeIs("1.19.5"));
	afterAll(() => opencodeIs());

	it("stops the turn and sends the message as the next one", async () => {
		const t = await working("queue-opencode", false);
		const key = word();
		expect((await lineOf(t.id)).takesNow).toBeUndefined();

		await post(t.id, { text: `alpha ${key}`, mode: "now" });
		await got(() => prompts(key), key);

		expect([steers(key), prompts(key)]).toEqual([[], [`alpha ${key}`]]);
	});
});

describe("a turn that ends before OpenCode goes on", () => {
	it("says OpenCode kept it when stopped, and never sends it by itself, also not on Continue", async () => {
		const t = await working();
		const [key, after] = [word(), word()];
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => prompts(key), key);
		await post(t.id, { text: `later ${after}` });
		await quiet(500);

		await stop(t.id);
		await becomes(t.id, "cancelled");
		const line = await lineWhen(t.id, (l) => !!l.unsure, "the unsure row");

		expect(line.unsure?.map((u) => [u.messageId, u.why.code, u.why.text, u.can])).toEqual([
			[messageId, "kept", KEPT, ["send_again", "dismiss"]],
		]);
		expect([line.messages.map((m) => m.text), line.paused?.cause]).toEqual([[`later ${after}`], "stop"]);

		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST", body: { since: line.paused?.since } });
		await got(() => prompts(after), after);
		await becomes(t.id, "completed");
		await quiet();

		expect(prompts(key)).toHaveLength(1);
		expect(prompts(after)).toEqual([`later ${after}`]);
		expect((await lineOf(t.id)).unsure?.map((u) => u.messageId)).toEqual([messageId]);
		expect(await shown(t.id, text)).toEqual([[messageId, true, undefined]]);
	});

	it("sends one copy of a kept message on Send again", async () => {
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => prompts(key), key);
		await quiet(500);
		await stop(t.id);
		await becomes(t.id, "cancelled");
		await lineWhen(t.id, (l) => !!l.unsure, "the unsure row");

		const res = await again(t.id, messageId);
		await got(() => prompts(key), key, 2);
		await quiet();

		expect(res.status).toBe(200);
		expect(prompts(key).at(-1)).toBe(text);
		expect(prompts(key)).toHaveLength(2);
		expect((await lineOf(t.id)).unsure).toBeUndefined();
	});

	it("may not have been read when the turn ends by itself", async () => {
		const t = await working("queue-opencode-quiet");
		const key = word();
		const { messageId } = await sendNow(t.id, `alpha ${key}`);
		await got(() => prompts(key), key);
		await quiet(500);
		release(t.key);
		await becomes(t.id, "completed");
		const line = await lineWhen(t.id, (l) => !!l.unsure, "the unsure row");
		await quiet();

		expect(line.unsure?.map((u) => [u.messageId, u.why.code, u.can])).toEqual([[messageId, "no_sign", ["send_again", "dismiss"]]]);
		expect(prompts(key)).toHaveLength(1);
	});
});

describe("Send again for a message OpenCode went on after", () => {
	it("sends one copy, leaves the first where it is, and refuses a second press", async () => {
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => prompts(key), key);
		await quiet(500);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();

		const first = await again(t.id, messageId);
		await got(() => prompts(key), key, 2);
		await quiet();
		const second = await again(t.id, messageId);

		expect([first.status, typeof first.messageId, first.messageId !== messageId]).toEqual([200, "string", true]);
		expect({ status: second.status, code: second.code, message: second.message }).toEqual(SETTLED);
		expect(prompts(key)).toHaveLength(2);
		expect((await shown(t.id, text)).map((e) => e[0])).toEqual([messageId, first.messageId]);
	});
});

describe("a second prompt still unanswered when the turn's own is answered", () => {
	it("keeps the thread running until it is answered", async () => {
		const t = await working("queue-opencode-late");
		const key = word();
		const text = `alpha PL-LATE ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => prompts(key), key);
		await quiet(500);
		release(t.key);
		await quiet(2_000);

		expect((await row(t.id)).status).toBe("running");

		await becomes(t.id, "completed");
		await quiet();

		expect(JSON.stringify(await eventsOf(t.id))).toContain("Late words.");
		expect(await shown(t.id, text)).toEqual([[messageId, true, true]]);
		expect((await lineOf(t.id)).unsure).toBeUndefined();
	});
});
