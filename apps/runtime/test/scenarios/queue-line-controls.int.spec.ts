// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a person can do to the stored line, and what survives a stop, a failure and a restart. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const resumesAfterRestart = (on: boolean) =>
	pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: on } });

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

function sent(...keys: string[]): string[][] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return [];
	}
	return raw
		.split("\n")
		.filter(Boolean)
		.map((line) => keys.filter((k) => line.includes(k)))
		.filter((found) => found.length > 0);
}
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

type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string }[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);
const say = (id: string, text: string) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const sendNow = async (id: string, text: string) => {
	const found = (await lineOf(id)).messages.find((m) => m.text === text);
	await pl.api(`${threadPath(id)}/messages/${found?.messageId}/now`, { method: "POST", body: {} });
};

async function held(session = "queue-held") {
	const key = word();
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:${session} ${key}`, harness: "opencode" },
	});
	await gets([key], [[key]]);
	return { id, key };
}

/** A held thread with two messages waiting. */
async function lined(session?: string) {
	const t = await held(session);
	const [a, b] = [word(), word()];
	await say(t.id, `first ${a}`);
	await say(t.id, `second ${b}`);
	return { ...t, a, b, texts: [`first ${a}`, `second ${b}`] };
}

async function stopped() {
	const t = await lined();
	await stop(t.id);
	await becomes(t.id, "cancelled");
	return t;
}

async function answered(method: string, path: string, body?: unknown) {
	const res = await pl.fetchAs(method, path, body);
	const json = (await res.json()) as { code?: string; message?: string };
	return [res.status, json.code, json.message];
}

describe("Stop", () => {
	it("pauses the line and sends nothing from it", async () => {
		const t = await stopped();
		await quiet();

		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual(t.texts);
		expect(sent(t.a, t.b)).toEqual([]);
	});

	it("then Send now on a waiting message sends it, and the rest follow", async () => {
		const t = await stopped();
		release(t.a, t.b);

		await sendNow(t.id, t.texts[1] as string);

		await gets([t.a, t.b], [[t.b], [t.a]]);
		await becomes(t.id, "completed");
		expect((await lineOf(t.id)).paused).toBeNull();
	});

	it("then a person's next message starts the line again, in the order stored", async () => {
		const t = await stopped();
		const c = word();
		release(t.a, t.b, c);

		await say(t.id, `third ${c}`);

		await gets([t.a, t.b, c], [[t.a], [t.b], [c]]);
		await becomes(t.id, "completed");
		expect((await lineOf(t.id)).paused).toBeNull();
	});

	it("then Continue on the thread's schedules leaves the line held", async () => {
		const t = await stopped();
		release(t.a, t.b);

		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST", body: {} });
		await quiet();

		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual(t.texts);
		expect(sent(t.a, t.b)).toEqual([]);
	});

	it.each(["thread", "child"] as const)("then a message from another sender (%s) doesn't lift the pause", async (kind) => {
		const t = await stopped();
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
		const c = word();

		await dispatch.sendMessage(t.id, { text: `third ${c}`, origin: { kind, id: "someone", name: "Someone" } }, "queue");
		await quiet();

		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([...t.texts, `third ${c}`]);
		expect(sent(t.a, t.b, c)).toEqual([]);
	});
});

describe("a failed run with messages waiting", () => {
	const saidAndDone = (id: string) => {
		const key = word();
		release(key);
		return say(id, `go on ${key}`);
	};

	async function failed() {
		const t = await lined("queue-refused");
		release(t.key);
		await becomes(t.id, "failed");
		await eventually(() => lineOf(t.id), (l) => l.paused !== null, "the failure to hold the line", 20_000);
		return t;
	}

	it("pauses the line as failed_run", async () => {
		const t = await failed();

		expect((await lineOf(t.id)).paused?.cause).toBe("failed_run");
		expect(await waiting(t.id)).toEqual(t.texts);
		expect(sent(t.a, t.b)).toEqual([]);
	});

	it.each([
		["Send now on one", (t: { id: string; texts: string[] }) => sendNow(t.id, t.texts[0] as string)],
		["a person's new message", (t: { id: string }) => saidAndDone(t.id)],
	])("goes on with %s", async (_name, act) => {
		const t = await failed();
		release(t.a, t.b);

		await act(t);

		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
	});

	it("goes on with Retry, the refused turn first", async () => {
		const t = await failed();
		release(t.a, t.b);
		const { cutTurnId } = await row(t.id);

		await pl.api(`${threadPath(t.id)}/resume`, { method: "POST", body: { turnId: cutTurnId } });

		await gets([t.key, t.a, t.b], [[t.key], [t.key], [t.a], [t.b]]);
		await becomes(t.id, "completed");
	});
});

describe("a restart", () => {
	const restart = async () => {
		await pl.stop();
		await pl.boot();
		await (await pl.sessions()).process(new Date());
	};

	it("sends a message that was stored and never handed over, once", async () => {
		const t = await lined();
		release(t.a, t.b);

		await restart();
		release(t.key);

		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(t.a, t.b)).toEqual([[t.a], [t.b]]);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("never sends again on its own a message whose prompt went out, with Resume after a restart off", async () => {
		await resumesAfterRestart(false);
		try {
			const t = await lined();
			release(t.key);
			await gets([t.a, t.b], [[t.a]]);

			await restart();
			release(t.b);
			await quiet();

			expect(sent(t.a, t.b).filter((found) => found.includes(t.a))).toHaveLength(1);
			// The one that never went out is sent, or still waits for a person: never lost.
			const b = sent(t.a, t.b).filter((found) => found.includes(t.b)).length;
			expect(b + (await waiting(t.id)).length).toBe(1);
		} finally {
			await resumesAfterRestart(true);
		}
	});
});

describe("a person's hand on the line", () => {
	const place = (id: string, messageId: string, before: string | null) =>
		answered("PUT", `${threadPath(id)}/messages/${messageId}/place`, { before });
	const idsOf = async (id: string) => (await lineOf(id)).messages.map((m) => m.messageId);

	it("moves a message up, down and last; the agent gets them in that order, and a later one after them", async () => {
		const t = await lined();
		const [c, d] = [word(), word()];
		await say(t.id, `third ${c}`);
		const [one, two, three] = (await idsOf(t.id)) as [string, string, string];

		expect((await place(t.id, three, one))[0]).toBe(200);
		expect(await idsOf(t.id)).toEqual([three, one, two]);
		expect((await place(t.id, three, two))[0]).toBe(200);
		expect(await idsOf(t.id)).toEqual([one, three, two]);
		expect((await place(t.id, one, null))[0]).toBe(200);
		expect(await idsOf(t.id)).toEqual([three, two, one]);
		await say(t.id, `fourth ${d}`);

		release(t.a, t.b, c, d, t.key);
		await gets([t.a, t.b, c, d], [[c], [t.b], [t.a], [d]]);
	});

	it("keeps a moved message's place through a withdrawal and its undo", async () => {
		const t = await lined();
		await say(t.id, `third ${word()}`);
		const [one, two, three] = (await idsOf(t.id)) as [string, string, string];
		await place(t.id, three, one);

		await pl.api(`${threadPath(t.id)}/messages/${three}`, { method: "DELETE" });
		expect(await idsOf(t.id)).toEqual([one, two]);
		await pl.api(`${threadPath(t.id)}/messages/${three}/restore`, { method: "POST", body: {} });

		expect(await idsOf(t.id)).toEqual([three, one, two]);
	});

	it("an open edit holds its message while the next one goes, and saving the words lets it go too", async () => {
		const t = await lined();
		const now = word();
		const [one] = (await idsOf(t.id)) as [string, string];
		const { editId } = await pl.api<{ editId: string }>(`${threadPath(t.id)}/messages/${one}/edit`, {
			method: "POST",
			body: { replaces: null },
		});

		release(t.b, now, t.key);
		await gets([t.a, t.b], [[t.b]]);
		expect(await waiting(t.id)).toEqual([t.texts[0]]);
		expect((await answered("PATCH", `${threadPath(t.id)}/messages/${one}`, { text: now, editId }))[0]).toBe(200);

		await gets([t.a, t.b, now], [[t.b], [now]]);
	});

	it("refuses a move next to a message that no longer waits, and leaves the order", async () => {
		const t = await lined();
		await say(t.id, `third ${word()}`);
		const [gone, two, three] = (await idsOf(t.id)) as [string, string, string];
		release(t.key);
		await gets([t.a], [[t.a]]);

		expect((await place(t.id, three, gone)).slice(0, 2)).toEqual([409, "ALREADY_DELIVERED"]);
		expect(await idsOf(t.id)).toEqual([two, three]);
	});

	it.each(["schedule", "pr", "thread"] as const)("edits a message from another sender (%s), and the agent gets the new words", async (kind) => {
		const t = await held();
		const [old, now] = [word(), word()];
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
		await dispatch.sendMessage(t.id, { text: `old ${old}`, origin: { kind, id: "someone", name: "Someone" } }, "queue");
		const [id] = (await idsOf(t.id)) as [string];

		expect((await answered("PATCH", `${threadPath(t.id)}/messages/${id}`, { text: `new ${now}` }))[0]).toBe(200);
		release(now, old, t.key);

		await gets([old, now], [[now]]);
	});
});

describe("a message already handed over", () => {
	it.each([
		{ act: "edit", method: "PATCH", tail: "", body: { text: "changed" } },
		{ act: "withdraw", method: "DELETE", tail: "", body: undefined },
		{ act: "Send now", method: "POST", tail: "/now", body: {} },
		{ act: "a move", method: "PUT", tail: "/place", body: { before: null } },
	])("refuses $act as ALREADY_DELIVERED", async ({ method, tail, body }) => {
		const t = await held();
		const a = word();
		const { messageId } = await say(t.id, `first ${a}`);
		release(t.key);
		await gets([a], [[a]]);

		const [status, code] = await answered(method, `${threadPath(t.id)}/messages/${messageId}${tail}`, body);

		expect([status, code]).toEqual([409, "ALREADY_DELIVERED"]);
	});

	it("any number of messages wait, and the line is read a page of 100 at a time", async () => {
		const t = await held();
		// Stored through the service: a hundred requests in a row would meet the rate limit first.
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
		for (let n = 1; n <= 101; n++) await dispatch.sendMessage(t.id, { text: `number ${n}`, origin: { kind: "person" } }, "queue");

		type Page = { messages: { text: string }[]; after?: string };
		const first = await pl.api<Page>(`${threadPath(t.id)}/line`);
		const second = await pl.api<Page>(`${threadPath(t.id)}/line?after=${first.after}`);

		expect([...first.messages, ...second.messages].map((m) => m.text)).toEqual(
			Array.from({ length: 101 }, (_, i) => `number ${i + 1}`),
		);
		expect([first.messages.length, second.messages.length, second.after]).toEqual([100, 1, undefined]);
		await stop(t.id);
	});
});

describe("while something waits", () => {
	it("editing a sent message is refused as queued", async () => {
		const t = await stopped();
		const events = (await pl.api<{ events: { kind: string; seq: number }[] }>(`${threadPath(t.id)}/events?limit=200`)).events;
		const seq = events.find((e) => e.kind === "operator_message")?.seq;

		const preview = await pl.api<{ block: string | null }>(`${threadPath(t.id)}/rewind?seq=${seq}`);

		expect(preview.block).toBe("queued");
	});

	/** An idle thread with a message put straight into its line, after the thread is put away. */
	async function put(action: (id: string) => Promise<unknown>) {
		const t = await held();
		release(t.key);
		await becomes(t.id, "completed");
		await action(t.id);
		const { ThreadQueue } = await import("../../src/threads/queue/thread-queue.js");
		const queue = pl.resolve<InstanceType<typeof ThreadQueue>>(ThreadQueue) as InstanceType<typeof ThreadQueue>;
		const a = word();
		release(a);
		await (await pl.prisma()).$transaction((tx) =>
			queue.add(tx, { threadId: t.id, text: `later ${a}`, sender: { kind: "schedule" } }),
		);
		await (await pl.sessions()).process(new Date());
		await quiet();
		return { ...t, a };
	}
	const archive = (id: string, on: boolean) =>
		pl.api(`${threadPath(id)}/archive`, { method: "POST", body: { on } });

	it("Archive holds the line and unarchive lets it go on", async () => {
		const t = await put((id) => archive(id, true));
		expect(sent(t.a)).toEqual([]);

		await archive(t.id, false);
		await (await pl.sessions()).process(new Date());

		await gets([t.a], [[t.a]]);
		await becomes(t.id, "completed");
	});

});

describe("thread list rows", () => {
	/** Each listed thread's `line`, by id, wherever the list's shape keeps its rows. */
	async function lines() {
		const found = new Map<string, unknown>();
		const walk = (node: unknown) => {
			if (!node || typeof node !== "object") return;
			const at = node as { id?: unknown; status?: unknown; line?: unknown };
			if (typeof at.id === "string" && "status" in at) found.set(at.id, at.line ?? "absent");
			for (const child of Object.values(node)) walk(child);
		};
		walk(await pl.api("/threads/feed?limit=50"));
		return found;
	}

	it("carry how many wait and whether paused, nothing when none waits, from one query", async () => {
		const idle = await held();
		release(idle.key);
		await becomes(idle.id, "completed");
		const running = await lined();
		const paused = await stopped();
		const { queueItem } = await pl.prisma();
		const reads = (["groupBy", "findMany"] as const).map((name) => vi.spyOn(queueItem, name));

		const listed = await lines();
		const calls = reads.map((spy) => spy.mock.calls.length);
		for (const spy of reads) spy.mockRestore();

		expect([listed.get(idle.id), listed.get(running.id), listed.get(paused.id)]).toEqual([
			"absent",
			{ waiting: 2, paused: false },
			{ waiting: 2, paused: true },
		]);
		expect(calls).toEqual([1, 0]);
		await stop(running.id);
	});

	it("count messages only, never a question kept in the line", async () => {
		const asking = await lined();
		const only = await held();
		const { ThreadQueue } = await import("../../src/threads/queue/thread-queue.js");
		const { PrismaService } = await import("../../src/store/prisma/prisma.service.js");
		const queue = pl.resolve<InstanceType<typeof ThreadQueue>>(ThreadQueue) as InstanceType<typeof ThreadQueue>;
		const prisma = pl.resolve<InstanceType<typeof PrismaService>>(PrismaService) as InstanceType<typeof PrismaService>;
		for (const threadId of [asking.id, only.id])
			await prisma.$transaction((tx) =>
				queue.add(tx, { threadId, text: "which pool?", sender: { kind: "thread", id: "helper", name: "Helper" }, kind: "question" }),
			);

		const listed = await lines();

		expect([listed.get(asking.id), listed.get(only.id)]).toEqual([{ waiting: 2, paused: false }, "absent"]);
		await stop(asking.id);
		await stop(only.id);
	});
});
