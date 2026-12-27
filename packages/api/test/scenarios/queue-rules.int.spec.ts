// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a thread's own Stop, Continue, a question, a usage limit and an edit do to the line. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp({ mcp: true });
const { thread, call } = threadKit(pl);
const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });

beforeAll(async () => {
	await pl.boot();
	await preview(true);
	const value = JSON.stringify({ agentsStartThreads: "allow", children: 20, perTree: 50, turnsPerDay: 10_000, pairPerDay: 1_000 });
	await (await pl.prisma()).setting.upsert({ where: { key: "threads.tree" }, create: { key: "threads.tree", value }, update: { value } });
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
/** For each prompt carrying any of `keys`, which of them it carries. */
const sent = (...keys: string[]) =>
	prompts()
		.map((line) => keys.filter((k) => line.includes(k)))
		.filter((found) => found.length > 0);
const gets = (keys: string[], expected: string[][]) =>
	eventually(
		async () => sent(...keys),
		(s) => s.length >= expected.length,
		`the agent to get ${expected.length} messages`,
		20_000,
	).then((s) => expect(s).toEqual(expected));

const quiet = () => new Promise((r) => setTimeout(r, 1_500));
const row = async (id: string) => (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 20_000);

type Message = { messageId: string; text: string; editId?: string | null; editedAt?: string | null };
type Line = { paused: { cause: string; since: string } | null; messages: Message[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);
const holdOf = async (id: string) => (await lineOf(id)).paused;
const say = (id: string, text: string, mode: "queue" | "now" = "queue") =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const found = async (id: string, text: string) => {
	const m = (await lineOf(id)).messages.find((x) => x.text === text);
	if (!m) throw new Error(`no waiting message "${text}"`);
	return m;
};
const sendNow = async (id: string, text: string) =>
	pl.api(`${threadPath(id)}/messages/${(await found(id, text)).messageId}/now`, { method: "POST", body: {} });
const continues = (id: string, since: string | undefined) =>
	pl.api<{ resumed: number }>(`/threads/${id}/scheduled/resume`, { method: "POST", body: { since } });

async function held() {
	const key = word();
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-held ${key}`, harness: "opencode" },
	});
	await gets([key], [[key]]);
	return { id, key };
}

/** A held thread with two messages waiting. */
async function lined() {
	const t = await held();
	const [a, b] = [word(), word()];
	await say(t.id, `first ${a}`);
	await say(t.id, `second ${b}`);
	return { ...t, a, b, texts: [`first ${a}`, `second ${b}`] };
}

/** Another thread's agent, which may stop `to` and message it. */
async function agent(to: string) {
	const from = await thread("Agent", { accessLevel: "full-access" });
	await (await pl.prisma()).threadMessage.create({
		data: { rootId: from, fromId: to, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
	});
	const tool = async (name: string, args: Record<string, unknown>) => {
		const answer = await call(from, name, args);
		expect(answer.isError, JSON.stringify(answer.value)).toBe(false);
		return answer;
	};
	return {
		send: (text: string, requestId: string = randomUUID()) => tool("pl_thread_send", { to, text, mode: "queue", requestId }),
		from,
		stop: async () => {
			const answer = await tool("pl_thread_stop", { threads: [to], requestId: randomUUID() });
			expect(answer.text).toContain("1 stopped.");
		},
	};
}

describe("the one message after a thread's own Stop", () => {
	it("goes alone, past what waits; a repeat of an earlier request does not use it up, and the next one waits", async () => {
		const t = await held();
		const other = await agent(t.id);
		const [early, person, first, second] = [word(), word(), word(), word()];
		release(early, person, second);
		const request = randomUUID();
		await other.send(`early ${early}`, request);
		await say(t.id, `person ${person}`);

		await other.stop();
		await becomes(t.id, "cancelled");
		await other.send(`early ${early}`, request);
		await other.send(`orders ${first}`);

		await gets([early, person, first, second], [[first]]);
		await other.send(`more ${second}`);
		release(first);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(early, person, first, second)).toEqual([[first]]);
		expect(await waiting(t.id)).toEqual([`early ${early}`, `person ${person}`, `more ${second}`]);
		expect((await holdOf(t.id))?.cause).toBe("stop");
	});

	it.each(["before", "after"])("is not given when a person stopped the thread %s it did", async (when) => {
		// Messages wait, so the hold holds something: a person's message does not end it.
		const t = await lined();
		const other = await agent(t.id);
		const [direct, orders] = [word(), word()];
		release(orders, t.a, t.b);

		if (when === "before") {
			await stop(t.id);
			await becomes(t.id, "cancelled");
			await say(t.id, `direct ${direct}`, "now");
			await gets([direct], [[direct]]);
			await other.stop();
		} else {
			await other.stop();
			await becomes(t.id, "cancelled");
			await say(t.id, `direct ${direct}`, "now");
			await gets([direct], [[direct]]);
			await stop(t.id);
		}
		await becomes(t.id, "cancelled");

		await other.send(`orders ${orders}`);
		await quiet();

		expect(sent(orders)).toEqual([]);
		expect(await waiting(t.id)).toEqual([...t.texts, `orders ${orders}`]);
	});
});

describe("a stop an agent asks for", () => {
	it("counts as that thread's own Stop: the line is paused by it, and its next message goes alone", async () => {
		const t = await lined();
		const other = await agent(t.id);
		const orders = word();
		release(orders, t.a, t.b);

		await other.stop();
		await becomes(t.id, "cancelled");
		const { paused } = await pl.api<{ paused: { cause: string; by: { kind: string; id?: string } } | null }>(`${threadPath(t.id)}/line`);
		expect([paused?.cause, paused?.by.kind, paused?.by.id]).toEqual(["stop", "thread", other.from]);

		await other.send(`orders ${orders}`);
		await gets([t.key, orders], [[t.key], [orders]]);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(t.a, t.b)).toEqual([]);
		expect(await waiting(t.id)).toEqual(t.texts);
	});
});

describe("Continue", () => {
	it("brings back the schedules a Stop paused with the line, and neither for an older hold", async () => {
		const t = await lined();
		const db = await pl.prisma();
		const job = await db.cronJob.create({
			data: { threadId: t.id, name: "yearly", prompt: "look again", schedule: "0 0 1 1 *", recurring: true, nextAt: new Date(Date.now() + 3_600_000) },
		});
		const paused = async () => (await db.cronJob.findUniqueOrThrow({ where: { id: job.id } })).stoppedAt !== null;
		await stop(t.id);
		await becomes(t.id, "cancelled");
		const since = (await holdOf(t.id))?.since;
		const older = new Date(Date.parse(since ?? "") - 60_000).toISOString();
		expect(await paused()).toBe(true);

		expect(await continues(t.id, older)).toEqual({ resumed: 0 });
		expect([await paused(), await waiting(t.id)]).toEqual([true, t.texts]);

		release(t.a, t.b);
		expect(await continues(t.id, since)).toEqual({ resumed: 2 });
		expect(await paused()).toBe(false);
		await gets([t.a, t.b], [[t.a], [t.b]]);
	});

	it("releases nothing for an older hold, and does nothing twice", async () => {
		const t = await lined();
		await stop(t.id);
		await becomes(t.id, "cancelled");
		const older = (await holdOf(t.id))?.since;
		const c = word();
		await say(t.id, `direct ${c}`, "now");
		await gets([c], [[c]]);
		await stop(t.id);
		await becomes(t.id, "cancelled");
		const newer = (await holdOf(t.id))?.since;
		expect(newer).not.toBe(older);
		release(t.a, t.b);

		expect(await continues(t.id, older)).toEqual({ resumed: 0 });
		await quiet();
		expect((await holdOf(t.id))?.since).toBe(newer);
		expect(await waiting(t.id)).toEqual(t.texts);
		expect(sent(t.a, t.b)).toEqual([]);

		expect(await continues(t.id, newer)).toEqual({ resumed: 1 });
		expect(await continues(t.id, newer)).toEqual({ resumed: 0 });
		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(t.a, t.b)).toEqual([[t.a], [t.b]]);
	});
});

describe("Send now while a question is open", () => {
	it("waits as the first and leaves the question; both go once it is answered and the turn ended", async () => {
		const asked = word();
		const id = await pl.startChat(`${asked} fake-session:ask`);
		const events = async () => (await pl.api<{ events: { kind: string; askId?: string }[] }>(`${threadPath(id)}/events?limit=200`)).events;
		const ask = await eventually(
			async () => (await events()).find((e) => e.kind === "permission_ask"),
			(a) => Boolean(a),
			"the question",
			30_000,
		);
		const [plain, direct, pressed] = [word(), word(), word()];
		await say(id, `plain ${plain}`);
		await say(id, `pressed ${pressed}`);

		await say(id, `direct ${direct}`, "now");
		await sendNow(id, `pressed ${pressed}`);
		await quiet();

		expect((await events()).filter((e) => e.kind === "ask_closed")).toEqual([]);
		expect((await row(id)).status).toBe("running");
		expect(sent(plain, direct, pressed)).toEqual([]);
		expect(await waiting(id)).toEqual([`direct ${direct}`, `pressed ${pressed}`, `plain ${plain}`]);

		await pl.api(`${threadPath(id)}/asks/${ask?.askId}`, { method: "POST", body: { decision: "approve" } });

		await gets([plain, direct, pressed], [[direct], [pressed], [plain]]);
	});
});

describe("a usage limit with its resume scheduled", () => {
	async function limited() {
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "Please look fake-session:queue-limit", harness: "opencode" },
		});
		await becomes(id, "completed");
		const cut = word();
		await say(id, `From the queue ${cut}`);
		await eventually(async () => (await row(id)).endReason, (r) => r === "limited", "the limit", 20_000);
		await pl.stopRecorded(id, 30_000);
		await gets([cut], [[cut]]);
		return { id, cut };
	}

	it("keeps a person's message waiting, and the resume sends the cut message first", async () => {
		const t = await limited();
		const later = word();

		await say(t.id, `later ${later}`);
		await quiet();
		expect(sent(t.cut, later)).toEqual([[t.cut]]);
		expect(await waiting(t.id)).toEqual([`later ${later}`]);

		const session = await pl.api<{ session: { limit: { nextAttemptAt: string } } }>(threadPath(t.id));
		await (await pl.sessions()).process(new Date(Date.parse(session.session.limit.nextAttemptAt) + 60_000));

		await gets([t.cut, later], [[t.cut], [t.cut], [later]]);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("tries a message sent now at once", async () => {
		const t = await limited();
		const direct = word();

		await say(t.id, `direct ${direct}`, "now");

		await gets([direct], [[direct]]);
	});
});

const FILE_WORDS = "pods: 3";
const QUOTE = "the quoted line of the edit";

async function answered(method: string, path: string, body?: unknown) {
	const res = await pl.fetchAs(method, path, body);
	const json = (await res.json()) as { code?: string };
	return [res.status, json.code];
}
const editPath = async (id: string, messageId: string) => `${threadPath(id)}/messages/${messageId}`;
const open = async (id: string, messageId: string, replaces: string | null = null) =>
	pl.api<{ editId: string; text: string }>(`${await editPath(id, messageId)}/edit`, { method: "POST", body: { replaces } });
const keep = async (id: string, messageId: string, editId: string, text: string) =>
	pl.api(`${await editPath(id, messageId)}/edit`, { method: "PUT", body: { editId, text } });
const cancel = async (id: string, messageId: string, editId: string) =>
	pl.api(`${await editPath(id, messageId)}/edit`, { method: "DELETE", body: { editId } });
const save = async (id: string, messageId: string, body: Record<string, unknown>) =>
	pl.api(await editPath(id, messageId), { method: "PATCH", body });

/** A held thread with two messages, the first one open for an edit. */
async function editing() {
	const t = await lined();
	const { messageId } = await found(t.id, t.texts[0] as string);
	const { editId } = await open(t.id, messageId);
	return { ...t, messageId, editId };
}

/** `editing`, whose turn then ended: only the message being edited is left waiting, in a free thread. */
async function alone() {
	const t = await editing();
	release(t.key, t.b);
	await gets([t.a, t.b], [[t.b]]);
	await becomes(t.id, "completed");
	await quiet();
	expect(sent(t.a, t.b)).toEqual([[t.b]]);
	return t;
}

describe("editing a waiting message", () => {
	it("passes it by while the ones behind it go, and save sends the new text, file and quote once", async () => {
		const t = await alone();
		const fresh = word();
		release(fresh);
		const file = await pl.upload(`/threads/${t.id}/attachments`, `${FILE_WORDS}\n`, "edit-notes");

		await save(t.id, t.messageId, {
			editId: t.editId,
			text: `rewritten ${fresh}`,
			attachments: [file.id],
			quotes: [{ source: { threadId: t.id, kind: "transcript" }, text: QUOTE }],
		});

		await gets([t.a, t.b, fresh], [[t.b], [fresh]]);
		await quiet();
		const prompt = prompts().find((p) => p.includes(fresh)) as string;
		expect([prompt.includes("edit-notes"), prompt.includes(FILE_WORDS), prompt.includes(QUOTE), prompt.includes(t.a)]).toEqual([true, true, true, false]);
		expect(sent(t.a, t.b, fresh)).toEqual([[t.b], [fresh]]);
	});

	it("sends it as it was when the edit is cancelled in a free thread", async () => {
		const t = await alone();
		await keep(t.id, t.messageId, t.editId, "half written");
		release(t.a);

		await cancel(t.id, t.messageId, t.editId);

		await gets([t.a, t.b], [[t.b], [t.a]]);
		expect(prompts().join("")).not.toContain("half written");
	});

	it("moves to another device with the unfinished words, and the old one changes nothing", async () => {
		const t = await editing();
		await keep(t.id, t.messageId, t.editId, "half written");

		const second = await open(t.id, t.messageId, t.editId);

		expect(second.text).toBe("half written");
		expect(second.editId).not.toBe(t.editId);
		const path = await editPath(t.id, t.messageId);
		expect(await answered("PUT", `${path}/edit`, { editId: t.editId, text: "late" })).toEqual([409, "EDIT_MOVED"]);
		expect(await answered("PATCH", path, { editId: t.editId, text: "late" })).toEqual([409, "EDIT_MOVED"]);
		expect(await answered("DELETE", `${path}/edit`, { editId: t.editId })).toEqual([409, "EDIT_MOVED"]);
		const now = await found(t.id, t.texts[0] as string);
		expect([now.editId, now.editedAt ?? null]).toEqual([second.editId, null]);
		expect((await open(t.id, t.messageId, second.editId)).text).toBe("half written");
	});

	it.each([
		["a turn runs", editing],
		["the thread is at rest", alone],
	])("answers a plain edit that names no open edit with EDIT_MOVED, and changes nothing, while %s", async (_when, opened) => {
		const t = await opened();

		const answer = await answered("PATCH", await editPath(t.id, t.messageId), { text: "from somewhere else" });

		expect(answer).toEqual([409, "EDIT_MOVED"]);
		const now = await found(t.id, t.texts[0] as string);
		expect([now.text, now.editId, now.editedAt ?? null]).toEqual([t.texts[0], t.editId, null]);
	});

	it("is refused once the agent has the message", async () => {
		const t = await lined();
		const { messageId } = await found(t.id, t.texts[0] as string);
		release(t.key);
		await gets([t.a], [[t.a]]);

		expect(await answered("POST", `${threadPath(t.id)}/messages/${messageId}/edit`, { replaces: null })).toEqual([
			409,
			"ALREADY_DELIVERED",
		]);
	});

	it("stays held through a restart, and Continue passes it by", async () => {
		const t = await editing();
		await stop(t.id);
		await becomes(t.id, "cancelled");
		release(t.a, t.b);

		await pl.stop();
		await pl.boot();

		expect((await found(t.id, t.texts[0] as string)).editId).toBe(t.editId);
		await continues(t.id, (await holdOf(t.id))?.since);
		await gets([t.a, t.b], [[t.b]]);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(t.a, t.b)).toEqual([[t.b]]);
		expect(await waiting(t.id)).toEqual([t.texts[0]]);
	});

	it("comes back as it was before the edit when taken back and undone, and goes", async () => {
		const t = await alone();
		await keep(t.id, t.messageId, t.editId, "half written");
		release(t.a);
		const path = await editPath(t.id, t.messageId);

		await pl.api(path, { method: "DELETE" });
		await pl.api(`${path}/restore`, { method: "POST", body: {} });

		await gets([t.a, t.b], [[t.b], [t.a]]);
		expect(prompts().join("")).not.toContain("half written");
	});

	it.each(["schedule", "pr"] as const)("is refused for a %s's message", async (kind) => {
		const t = await held();
		const { ThreadQueue } = await import("../../src/infrastructure/queue/thread-queue.js");
		const queue = pl.resolve<InstanceType<typeof ThreadQueue>>(ThreadQueue) as InstanceType<typeof ThreadQueue>;
		const { item } = await (await pl.prisma()).$transaction((tx) =>
			queue.add(tx, { threadId: t.id, text: `job ${word()}`, sender: { kind } }),
		);

		expect(await answered("POST", `${threadPath(t.id)}/messages/${item.id}/edit`, { replaces: null })).toEqual([
			409,
			"ALREADY_DELIVERED",
		]);
	});
});
