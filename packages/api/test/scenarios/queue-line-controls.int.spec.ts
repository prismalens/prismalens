// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a person can do to the stored line, and what survives a stop, a failure and a restart. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });
const resumesAfterRestart = (on: boolean) =>
	pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: on } });

beforeAll(async () => {
	await pl.boot();
	await preview(true);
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
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 20_000);

type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string }[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);
const say = (id: string, text: string) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const resume = (id: string) => pl.api(`/threads/${id}/scheduled/resume`, { method: "POST", body: {} });

async function held(session = "queue-held") {
	const key = word();
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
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

	it("then Resume sends the line in order", async () => {
		const t = await stopped();
		release(t.a, t.b);

		await resume(t.id);

		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
		expect((await lineOf(t.id)).paused).toBeNull();
	});

	it("then a person's next message joins the bottom and starts nothing, until Continue", async () => {
		const t = await stopped();
		const c = word();
		release(t.a, t.b, c);

		await say(t.id, `third ${c}`);
		await quiet();

		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([...t.texts, `third ${c}`]);
		expect(sent(t.a, t.b, c)).toEqual([]);
		await resume(t.id);
		await gets([t.a, t.b, c], [[t.a], [t.b], [c]]);
		await becomes(t.id, "completed");
	});

	it.each(["thread", "app"] as const)("then a message from another sender (%s) doesn't lift the pause", async (kind) => {
		const t = await stopped();
		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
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
	async function failed() {
		const t = await lined("queue-refused");
		release(t.key);
		await becomes(t.id, "failed");
		await quiet();
		return t;
	}

	it("pauses the line as failed_run", async () => {
		const t = await failed();

		expect((await lineOf(t.id)).paused?.cause).toBe("failed_run");
		expect(await waiting(t.id)).toEqual(t.texts);
		expect(sent(t.a, t.b)).toEqual([]);
	});

	it("goes on with Resume", async () => {
		const t = await failed();
		release(t.a, t.b);

		await resume(t.id);

		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
	});

	it("goes on with Retry, the refused turn first", async () => {
		const t = await failed();
		release(t.a, t.b);
		const { cutTurnId } = await row(t.id);

		await pl.api(`${threadPath(t.id)}/resume`, { method: "POST", body: { turnId: cutTurnId } });

		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
		expect(sent(t.key)).toHaveLength(2);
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

describe("a message already handed over", () => {
	it.each([
		{ act: "edit", method: "PATCH", tail: "", body: { text: "changed" } },
		{ act: "withdraw", method: "DELETE", tail: "", body: undefined },
		{ act: "Send now", method: "POST", tail: "/now", body: {} },
	])("refuses $act as ALREADY_DELIVERED", async ({ method, tail, body }) => {
		const t = await held();
		const a = word();
		const { messageId } = await say(t.id, `first ${a}`);
		release(t.key);
		await gets([a], [[a]]);

		const [status, code] = await answered(method, `${threadPath(t.id)}/messages/${messageId}${tail}`, body);

		expect([status, code]).toEqual([409, "ALREADY_DELIVERED"]);
	});

	it("the 21st waiting message is refused in words", async () => {
		const t = await held();
		// Stored through the service: twenty requests in a row would meet the rate limit first.
		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
		for (let n = 1; n <= 20; n++) await dispatch.sendMessage(t.id, { text: `number ${n}`, origin: { kind: "person" } }, "queue");

		const [status, , message] = await answered("POST", `${threadPath(t.id)}/messages`, { text: "one more", mode: "queue" });

		expect([status, message]).toEqual([409, "20 messages already wait in this thread"]);
		expect(await waiting(t.id)).toHaveLength(20);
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
		const { ThreadQueue } = await import("../../src/infrastructure/queue/thread-queue.js");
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

	it("Delete sends nothing", async () => {
		const t = await stopped();
		release(t.a, t.b);
		const count = await pl.api<{ batchId: string }>("/threads/batch/count", {
			method: "POST",
			body: { action: "delete", ids: [t.id] },
		});

		await pl.api(`/threads/batch/${count.batchId}/apply`, { method: "POST", body: {} });
		await (await pl.sessions()).process(new Date());
		await quiet();

		expect(sent(t.a, t.b)).toEqual([]);
		const left = await (await pl.prisma()).investigation.findUnique({ where: { id: t.id } });
		expect(left === null || left.deleteAt !== null).toBe(true);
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
		const { ThreadQueue } = await import("../../src/infrastructure/queue/thread-queue.js");
		const { PrismaService } = await import("../../src/core/prisma/prisma.service.js");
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
