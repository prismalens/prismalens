// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A run that fails before its agent takes the waiting message it started for, and what a Stop answers. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadFeed } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun, setFakeOpenError } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();
const REFUSED = { code: -32603, message: "The agent refused the model." };
const WAITS = "Waits until you press Continue";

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
afterEach(() => {
	setFakeOpenError(null, pl.fakeState);
	release(...made.splice(0));
});

function lines(file: string): string[] {
	try {
		return readFileSync(join(pl.fakeState, file), "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}
/** For each prompt carrying any of `keys`, which of them it carries. */
const sent = (...keys: string[]) =>
	lines("prompts.jsonl")
		.map((line) => keys.filter((k) => line.includes(k)))
		.filter((found) => found.length > 0);
const gets = (keys: string[], expected: string[][]) =>
	eventually(async () => sent(...keys), (s) => s.length >= expected.length, `the agent to get ${expected.length} messages`, 30_000).then((s) =>
		expect(s).toEqual(expected),
	);
const quiet = () => new Promise((r) => setTimeout(r, 1_500));
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 30_000);

type Row = { messageId: string; text: string; why?: { text: string }; can?: string[] };
type Line = { paused: { cause: string } | null; messages: Row[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
type Answer = { state: string; messageId?: string };
const post = (id: string, body: Record<string, unknown>) =>
	pl.api<Answer>(`${threadPath(id)}/messages`, { method: "POST", body: { mode: "queue", messageId: randomUUID(), ...body } });
/** What the failure box's Retry sends. */
const retry = (id: string, pick: Record<string, unknown> = {}) => post(id, { text: "Try that again.", retry: true, ...pick });

/** The line as a person reads it: the hold's cause, and each message with why it waits and whether it can go now. */
const shown = async (id: string) => {
	const line = await lineOf(id);
	return {
		cause: line.paused?.cause,
		rows: line.messages.map((m) => [m.messageId, m.why?.text, m.can?.includes("send_now")]),
	};
};

/** Until a run that could not open has put the line back under `failed_run`. */
const refusedAgain = (id: string) =>
	eventually(
		async () => ({ cause: (await lineOf(id)).paused?.cause, status: (await row(id)).status }),
		(s) => s.cause === "failed_run" && s.status !== "running" && s.status !== "pending",
		`the run of ${id} to fail`,
		30_000,
	);

/** A thread whose next run failed while opening, with the message it was started for and one behind. */
async function unstarted() {
	const key = word();
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-models ${key}`, harness: "opencode" },
	});
	await gets([key], [[key]]);
	const [a, b] = [word(), word()];
	const first = (await post(id, { text: `first ${a}` })).messageId as string;
	const second = (await post(id, { text: `second ${b}` })).messageId as string;
	await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
	await becomes(id, "cancelled");
	setFakeOpenError(REFUSED, pl.fakeState);
	// Continue starts a run for the first of them, and the agent refuses to open it.
	await pl.api(`/threads/${id}/scheduled/resume`, { method: "POST", body: {} });
	await refusedAgain(id);
	await quiet();
	expect(sent(a, b)).toEqual([]);
	const held = {
		cause: "failed_run",
		rows: [
			[first, WAITS, true],
			[second, WAITS, true],
		],
	};
	return { id, a, b, first, second, held };
}

describe("a run that fails before the agent takes its waiting message", () => {
	it("holds the line as failed_run, each row waiting for Continue and offering Send now", async () => {
		const t = await unstarted();

		expect(await shown(t.id)).toEqual(t.held);
	});

	it("Retry that fails again answers with that message, adds nothing, and leaves the rows as they were", async () => {
		const t = await unstarted();

		const answer = await retry(t.id);
		await quiet();
		await refusedAgain(t.id);

		expect(answer).toEqual({ state: "resumed", messageId: t.first });
		expect(await shown(t.id)).toEqual(t.held);
	});

	it("Retry pressed again sends that same message first, once, and the line gets no new one", async () => {
		const t = await unstarted();
		await retry(t.id);
		await quiet();
		await refusedAgain(t.id);
		setFakeOpenError(null, pl.fakeState);
		release(t.a, t.b);

		const answer = await retry(t.id);

		expect(answer).toEqual({ state: "resumed", messageId: t.first });
		await gets([t.a, t.b], [[t.a], [t.b]]);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(t.a, t.b)).toEqual([[t.a], [t.b]]);
		expect(lines("prompts.jsonl").filter((l) => l.includes("Try that again."))).toEqual([]);
		expect((await lineOf(t.id)).messages).toEqual([]);
	});

	it("says on a failed thread that Retry sends the message that waits first, and it does", async () => {
		const key = word();
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-outcomes ${key}`, harness: "opencode" },
		});
		await gets([key], [[key]]);
		const [a, b] = [word(), word()];
		await post(id, { text: `WORD-FAIL ${a}` });
		await post(id, { text: `second ${b}` });
		release(key);
		await becomes(id, "failed");
		await quiet();
		setFakeOpenError(REFUSED, pl.fakeState);
		// Continue starts a run for the one that waits, and the agent refuses to open it.
		await pl.api(`/threads/${id}/scheduled/resume`, { method: "POST", body: {} });
		await refusedAgain(id);
		await quiet();
		expect([(await row(id)).status, sent(b)]).toEqual(["failed", []]);

		const line = await pl.api<{ retrySends?: string }>(`${threadPath(id)}/line`);
		const feed = await pl.api<ThreadFeed>("/threads/feed?limit=100");
		const rows: { retrySends?: string }[] = [];
		JSON.stringify(feed, (_k, v) => {
			if (v && typeof v === "object" && v.id === id && "status" in v) rows.push(v);
			return v;
		});
		expect([line.retrySends, ...rows.map((r) => r.retrySends)]).toEqual(["waiting", "waiting"]);
		setFakeOpenError(null, pl.fakeState);

		await retry(id);

		await gets([a, b], [[a], [b]]);
		expect(lines("prompts.jsonl").filter((l) => l.includes("Try that again."))).toEqual([]);
	});

	it("Retry after that message was removed never picks the next one in its place", async () => {
		const t = await unstarted();
		await pl.api(`${threadPath(t.id)}/messages/${t.first}`, { method: "DELETE" });
		setFakeOpenError(null, pl.fakeState);
		const words = `again ${word()}`;

		const answer = await retry(t.id, { text: words });

		expect(answer.messageId).not.toBe(t.second);
		await gets([t.a, t.b, words], [[words]]);
	});

	it("Retry while that message is being edited is refused in words, and the line stays as it was", async () => {
		const t = await unstarted();
		await pl.api(`${threadPath(t.id)}/messages/${t.first}/edit`, { method: "POST", body: { replaces: null } });
		setFakeOpenError(null, pl.fakeState);

		const res = await pl.fetchAs("POST", `${threadPath(t.id)}/messages`, {
			text: "Try that again.",
			retry: true,
			mode: "queue",
			messageId: randomUUID(),
		});

		expect([res.status, ((await res.json()) as { message?: string }).message]).toEqual([
			409,
			"This message is being edited. Save or cancel the edit first.",
		]);
		await quiet();
		expect((await lineOf(t.id)).messages.map((m) => m.messageId)).toEqual([t.first, t.second]);
		expect(sent(t.a, t.b)).toEqual([]);
	});

	it("opens the run with the model and level picked with the Retry", async () => {
		const t = await unstarted();
		setFakeOpenError(null, pl.fakeState);
		const model = "anthropic/claude-opus-5-5";

		await retry(t.id, { model, accessLevel: "full-access" });
		await gets([t.a], [[t.a]]);

		const picked = await row(t.id);
		expect([picked.model, picked.accessLevel]).toEqual([model, "full-access"]);
		const set = lines("config.jsonl").map((l) => JSON.parse(l) as { configId: string; value: string });
		expect(set.filter((c) => c.configId === "model").at(-1)?.value).toBe(model);
	});
});

describe("the answer to a Stop on a run still working", () => {
	it("says when the Stop was asked for", async () => {
		const key = word();
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-held ${key}`, harness: "opencode" },
		});
		await gets([key], [[key]]);
		const before = Date.now();

		const answer = await pl.api<{ stopRequestedAt?: string | null }>(`${threadPath(id)}/cancel`, { method: "POST" });

		expect(typeof answer.stopRequestedAt).toBe("string");
		const at = Date.parse(answer.stopRequestedAt as string);
		expect(at >= before - 1_000 && at <= Date.now() + 1_000).toBe(true);
	});
});
