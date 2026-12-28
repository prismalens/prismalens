// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A Stop names a message, not a try of it: it reaches the retry of that message and never the next one.
 * The agent's own record of prompts and cancels is read beside the thread.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent, ThreadLinks } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeEffects, releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { PROVIDER_RETRY_NOTE } from "../../src/agents/engine/run/provider-failure.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 45_000 });

const pl = new ScenarioApp();
const { thread, set, call } = threadKit(pl);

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
const release = (key: string) => releaseRun(key, pl.fakeState);
afterEach(() => {
	vi.restoreAllMocks();
	for (const key of made.splice(0)) release(key);
});

function jsonl<T>(file: string): T[] {
	try {
		return readFileSync(join(pl.fakeState, file), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as T);
	} catch {
		return [];
	}
}
type Sent = { sessionId: string; prompt: { text?: string }[] };
/** What the agent was prompted with for the message holding `key`; the thread namer's prompts aside. */
const prompts = (key: string) =>
	jsonl<Sent>("prompts.jsonl")
		.map((p) => ({ sessionId: p.sessionId, text: p.prompt.map((b) => b.text ?? "").join("") }))
		.filter((p) => p.text.includes(key) && !p.text.startsWith("You name threads."));
/** Which of those prompts were a retry. */
const tries = (key: string) => prompts(key).map((p) => p.text.startsWith(PROVIDER_RETRY_NOTE));
/** The cancels that reached the message's session. One Stop may send several: each update after it asks again. */
const cancels = (key: string) => {
	const session = prompts(key)[0]?.sessionId;
	return jsonl<{ sessionId: string }>("cancels.jsonl").filter((c) => c.sessionId === session).length;
};
const cancelled = (key: string) => cancels(key) > 0;
const prompted = (key: string, n: number) =>
	eventually(async () => prompts(key).length, (got) => got >= n, `prompt ${n} of ${key}`, 20_000);

const db = () => pl.prisma();
const row = async (id: string) => (await db()).thread.findUniqueOrThrow({ where: { id } });
const job = async (id: string) => (await db()).job.findUniqueOrThrow({ where: { threadId: id } });
const events = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;
const retries = async (id: string) =>
	(await events(id)).flatMap((e) => (e.kind === "provider_retry" ? [[e.attempt, e.phase]] : []));
/** The thread once its run is over, so nothing further can reach the agent from it. */
const over = (id: string, status: string) =>
	eventually(
		async () => ({ thread: (await row(id)).status, job: (await job(id)).status }),
		(s) => s.thread === status && s.job !== "running" && s.job !== "pending",
		`thread ${id} to end ${status}`,
		20_000,
	);

async function start(session: string, key: string) {
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: `Look at the pool fake-session:${session} ${key}`,
			harness: "claude-code",
			accessLevel: "supervised",
		},
	});
	return threadId;
}
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });

type Line = { paused: { cause: string } | null; messages: { text: string }[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => {
	const line = await lineOf(id);
	return { cause: line.paused?.cause ?? null, texts: line.messages.map((m) => m.text) };
};
const queue = (id: string, text: string) =>
	pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });

/** What the page's Stop button is shown for. */
const shown = async (id: string) =>
	(await pl.api<{ rootRequestId: string | null }>(threadPath(id))).rootRequestId;
/** The button pressed for `rootRequestId`, whatever runs by now. */
async function press(id: string, rootRequestId: string | null) {
	const res = await pl.fetchAs("POST", `${threadPath(id)}/cancel`, { rootRequestId });
	const { message, data } = (await res.json()) as { message?: string; data?: unknown };
	return { status: res.status, message, data };
}
const finished = (disposition: string) => ({
	status: 409,
	message: "That message has already finished.",
	data: { disposition },
});

/** A thread tool's Stop of `child`, held between being allowed and landing until `meanwhile` is over. */
async function lateStop(child: string, meanwhile: () => Promise<unknown>) {
	const me = await thread("Caller", { status: "running" });
	await set(child, { parentId: me, title: "Child" });
	const { root, payload } = await job(child);
	const meant = root ?? (JSON.parse(payload) as { turn: { id: string } }).turn.id;
	const { dispatch } = pl.running();
	const holdLine = dispatch.holdLine.bind(dispatch);
	const held = vi.spyOn(dispatch, "holdLine").mockImplementationOnce(async (...args) => {
		await meanwhile();
		return holdLine(...args);
	});
	const out = await call(me, "pl_thread_stop", { requestId: `stop-${randomUUID()}`, threads: [child] });
	expect(held.mock.calls.map(([, , asked]) => asked.root)).toEqual([meant]);
	return out.text.split("\n").find((l) => l.includes(short(child)));
}

describe("Stop and the retry of the same message", () => {
	it("Given the first try failed, When Stop is pressed on the retry, Then the agent is cancelled, the thread is stopped and no further try starts", async () => {
		const key = word();
		const id = await start("stop-retry", key);
		await prompted(key, 1);
		release(key);
		await prompted(key, 2);

		await stop(id);

		await over(id, "cancelled");
		expect(tries(key)).toEqual([false, true]);
		expect(cancelled(key)).toBe(true);
		expect(await retries(id)).toEqual([[2, "waiting"]]);
	});

	it("Given the wait before the retry, When Stop is pressed, Then the thread is stopped at once and the message is not sent again", async () => {
		const key = word();
		const id = await start("stop-retry-wait", key);
		await eventually(() => retries(id), (r) => r.length === 1, "the wait to start", 20_000);

		await stop(id);

		await over(id, "cancelled");
		expect(tries(key)).toEqual([false]);
		expect(cancelled(key)).toBe(true);
	});

	it("Given a Stop allowed during try 1 that lands during try 2, Then it stops that message: it names the message, not the try", async () => {
		const key = word();
		const id = await start("stop-retry", key);
		await prompted(key, 1);

		const line = await lateStop(id, async () => {
			release(key);
			await prompted(key, 2);
		});

		expect(line).toBe(`- stopped · ${short(id)} "Child" /threads/${id}`);
		await over(id, "cancelled");
		expect(tries(key)).toEqual([false, true]);
		expect(cancelled(key)).toBe(true);
	});

	it("Given an approval asked during the retry, When Stop is pressed, Then the ask ends unallowed and a late approval changes nothing", async () => {
		const key = word();
		const id = await start("stop-retry-ask", key);
		const ask = await eventually(
			async () => (await events(id)).flatMap((e) => (e.kind === "permission_ask" ? [e.askId] : [])),
			(asks) => asks.length === 1,
			"the retry to ask",
			20_000,
		);

		await stop(id);
		await over(id, "cancelled");
		const before = await events(id);
		const res = await pl.fetchAs("POST", `${threadPath(id)}/asks/${ask[0]}`, {
			answer: { kind: "permission", decision: "approve" },
		});

		expect([res.status, ((await res.json()) as { message?: string }).message]).toEqual([
			409,
			"This ask is no longer waiting: it was answered, timed out, or the run ended.",
		]);
		expect(await events(id)).toEqual(before);
		expect((await row(id)).status).toBe("cancelled");
		expect(fakeEffects(pl.fakeState)).toEqual([]);
		expect(tries(key)).toEqual([false, true]);
		expect(cancelled(key)).toBe(true);
	});

	it("Given the stopped retry then fails with a rate limit, Then the thread stays stopped and no third try starts", async () => {
		const key = word();
		const id = await start("stop-retry-late-error", key);
		await prompted(key, 2);

		await stop(id);

		await over(id, "cancelled");
		expect(tries(key)).toEqual([false, true]);
		expect(cancelled(key)).toBe(true);
		expect(await retries(id)).toEqual([[2, "waiting"]]);
	});
});

describe("Stop and the next message", () => {
	it("Given a message queued behind a retried one, When Stop is pressed and the stopped try answers late, Then the thread stays stopped and the queued message waits for Continue, never cancelled", async () => {
		const key = word();
		const next = word();
		const id = await start("stop-retry-late-answer", key);
		await prompted(key, 2);
		await queue(id, `Then the next ${next}`);

		await stop(id);

		await over(id, "cancelled");
		expect(await waiting(id)).toEqual({ cause: "stop", texts: [`Then the next ${next}`] });
		expect(prompts(next)).toEqual([]);
		expect(cancelled(key)).toBe(true);
		const sentByStop = cancels(key);

		await pl.api(`${threadPath(id)}/scheduled/resume`, { method: "POST", body: {} });

		await prompted(next, 1);
		await over(id, "completed");
		expect(prompts(next)).toHaveLength(1);
		expect(tries(key)).toEqual([false, true]);
		expect(cancels(key)).toBe(sentByStop);
	});

	it("Given a Stop allowed during a retried message that lands while the next one runs, Then the next one goes on uncancelled", async () => {
		const key = word();
		const next = word();
		const id = await start("stop-retry-next", key);
		await prompted(key, 2);
		await queue(id, `Then the next ${next}`);

		const line = await lateStop(id, async () => {
			release(key);
			await prompted(next, 1);
		});

		expect(line).toBe(
			`- skipped · ${short(id)} "Child" /threads/${id} · that turn has ended and a newer one runs`,
		);
		expect((await row(id)).status).toBe("running");
		expect((await row(id)).stopRequestedAt).toBeNull();
		expect(await waiting(id)).toEqual({ cause: null, texts: [] });
		release(next);
		await over(id, "completed");
		expect(prompts(next)).toHaveLength(1);
		expect(cancelled(key)).toBe(false);
	});
});

describe("The Stop button names the message it was shown for", () => {
	it("Given a queued message starts before a late press lands, Then the press answers already finished, the new message keeps running and its own Stop is there and works", async () => {
		const key = word();
		const next = word();
		const id = await start("stop-retry-next", key);
		await prompted(key, 2);
		await queue(id, `Then the next ${next}`);
		const first = await shown(id);
		release(key);
		await prompted(next, 1);

		expect(await press(id, first)).toEqual(finished("superseded"));

		expect((await row(id)).status).toBe("running");
		expect((await row(id)).stopRequestedAt).toBeNull();
		expect(await waiting(id)).toEqual({ cause: null, texts: [] });
		expect(cancelled(next)).toBe(false);
		const second = await shown(id);
		expect(second).toBe((await job(id)).root);
		expect(second).not.toBe(first);

		expect((await press(id, second)).status).toBe(200);
		await over(id, "cancelled");
		expect(cancelled(next)).toBe(true);
	});

	it("Given the button of try 1, When it is pressed during the retry, Then the retry is stopped: it is the same message", async () => {
		const key = word();
		const id = await start("stop-retry", key);
		await prompted(key, 1);
		const first = await shown(id);
		release(key);
		await prompted(key, 2);

		expect((await press(id, first)).status).toBe(200);

		await over(id, "cancelled");
		expect(tries(key)).toEqual([false, true]);
		expect(cancelled(key)).toBe(true);
	});

	it("Given the agent exited and PrismaLens took the message up again, When the button from before is pressed, Then it stops that message", async () => {
		const key = word();
		const id = await start("exit-then-hold", key);
		await prompted(key, 1);
		const first = await shown(id);
		const turn = (await job(id)).payload;
		release(key);
		await prompted(key, 2);
		expect((await job(id)).payload).not.toBe(turn);

		expect((await press(id, first)).status).toBe(200);

		await over(id, "cancelled");
		expect(prompts(key)).toHaveLength(2);
		expect(jsonl<{ sessionId: string }>("cancels.jsonl").map((c) => c.sessionId)).toContain(prompts(key)[1]?.sessionId);
	});

	it("Given a thread it was started from, When its next message starts and when it ends, Then that thread's links name the same message, then none", async () => {
		const key = word();
		const next = word();
		const id = await start("stop-retry-next", key);
		const parent = await thread("Parent");
		await set(id, { parentId: parent });
		const linked = async () =>
			(await pl.api<ThreadLinks>(`${threadPath(parent)}/links`)).started.map((c) => [c.id, c.rootRequestId]);
		await prompted(key, 2);
		const first = await shown(id);
		expect(await linked()).toEqual([[id, first]]);

		await queue(id, `Then the next ${next}`);
		release(key);
		await prompted(next, 1);
		const { root } = await job(id);
		expect(root).not.toBe(first);
		expect(await linked()).toEqual([[id, root]]);

		release(next);
		await over(id, "completed");
		expect(await linked()).toEqual([[id, null]]);
	});

	it("Given the message ended and nothing runs, When its button is pressed, Then it answers already finished and the thread stays completed", async () => {
		const key = word();
		const id = await start("stop-retry-next", key);
		await prompted(key, 2);
		const first = await shown(id);
		release(key);
		await over(id, "completed");

		expect(await press(id, first)).toEqual(finished("settled"));

		expect((await row(id)).status).toBe("completed");
		expect(await shown(id)).toBeNull();
	});

	it("Given a Stop that names no message, When a later message runs, Then it stops that one", async () => {
		const key = word();
		const next = word();
		const id = await start("stop-retry-next", key);
		await prompted(key, 2);
		await queue(id, `Then the next ${next}`);
		release(key);
		await prompted(next, 1);

		await stop(id);

		await over(id, "cancelled");
		expect(cancelled(next)).toBe(true);
	});
});
