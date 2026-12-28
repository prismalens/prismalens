// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The sender of a waiting message is told when a person edits, removes or puts it back. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
const { call } = threadKit(pl);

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

function prompts(): string[] {
	try {
		return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}
const promptText = (line: string) =>
	(JSON.parse(line) as { prompt: { text?: string }[] }).prompt.map((p) => p.text ?? "").join("\n");
const promptWith = (key: string) =>
	eventually(
		async () => prompts().map(promptText).find((t) => t.includes(key)) ?? "",
		(t) => t !== "",
		`the agent to get ${key}`,
		20_000,
	);
const quiet = () => new Promise((r) => setTimeout(r, 2_000));
const becomes = (id: string, status: string) =>
	eventually(
		async () => (await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } })).status,
		(s) => s === status,
		`thread ${id} to be ${status}`,
		20_000,
	);

type Event = { kind: string; messageId?: string; change?: string; text?: string; peerId?: string; peerTitle?: string; peerLink?: string };
const eventsOf = async (id: string) =>
	(await pl.api<{ events: Event[] }>(`${threadPath(id)}/events?limit=200`)).events;
const changes = async (id: string) =>
	(await eventsOf(id))
		.filter((e) => e.kind === "thread_message_changed")
		.map((e) => ({ messageId: e.messageId, change: e.change, text: e.text, peerId: e.peerId }));
type Line = { messages: { messageId: string; text: string }[] };
const found = async (id: string, part: string) => {
	const m = (await pl.api<Line>(`${threadPath(id)}/line`)).messages.find((x) => x.text.includes(part));
	if (!m) throw new Error(`no waiting message with "${part}"`);
	return m;
};
const edit = (id: string, messageId: string, text: string) =>
	pl.api(`${threadPath(id)}/messages/${messageId}`, { method: "PATCH", body: { text } });
const remove = (id: string, messageId: string) => pl.api(`${threadPath(id)}/messages/${messageId}`, { method: "DELETE" });
const restore = (id: string, messageId: string) =>
	pl.api(`${threadPath(id)}/messages/${messageId}/restore`, { method: "POST", body: {} });
const post = (id: string, text: string) =>
	pl.api<{ messageId?: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });

async function started(text: string, extra: Record<string, unknown> = {}) {
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text, harness: "opencode", ...extra },
	});
	return threadId;
}

/** A working thread T, and an idle thread A whose agent has sent T one message that waits. */
async function sentAndWaiting() {
	const keyT = word();
	const to = await started(`Target fake-session:queue-held ${keyT}`);
	await promptWith(keyT);
	const keyA = word();
	const from = await started(`Sender fake-session:queue-held ${keyA}`, { accessLevel: "full-access" });
	await promptWith(keyA);
	release(keyA);
	await becomes(from, "completed");
	await (await pl.prisma()).threadMessage.create({
		data: { rootId: from, fromId: to, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
	});
	const words = word();
	const answer = await call(from, "pl_thread_send", { to, text: `from A ${words}`, mode: "queue", requestId: randomUUID() });
	expect(answer.isError, JSON.stringify(answer.value)).toBe(false);
	const { messageId } = await found(to, words);
	return { from, to, messageId, words, keyT };
}

/** A's next turn, started by the person; the text of the prompt it was given. */
async function nextPrompt(from: string) {
	const key = word();
	release(key);
	await post(from, `go on ${key}`);
	const prompt = await promptWith(key);
	await becomes(from, "completed");
	return prompt;
}

const EDITED = /The user edited your waiting message to .*It now says:\s*\n/;
const REMOVED = /The user removed your waiting message to .*: it won't be delivered\./;

describe("both threads get the event", () => {
	it("for an edit (with the new text), a removal and an Undo, under the message's own id", async () => {
		const t = await sentAndWaiting();
		const sentOn = async (id: string) => (await eventsOf(id)).filter((e) => e.kind === "thread_message").map((e) => e.messageId);
		expect(await sentOn(t.from)).toContain(t.messageId);
		const text = `rewritten ${word()}`;

		await edit(t.to, t.messageId, text);
		await remove(t.to, t.messageId);
		await restore(t.to, t.messageId);

		const expected = (peerId: string) => [
			{ messageId: t.messageId, change: "edited", text, peerId },
			{ messageId: t.messageId, change: "removed", text: undefined, peerId },
			{ messageId: t.messageId, change: "restored", text: undefined, peerId },
		];
		expect(await changes(t.to)).toEqual(expected(t.from));
		expect(await changes(t.from)).toEqual(expected(t.to));
	});

	it("records none for a person's own message", async () => {
		const t = await sentAndWaiting();
		const mine = word();
		await post(t.to, `mine ${mine}`);
		const { messageId } = await found(t.to, mine);

		await edit(t.to, messageId, `mine again ${mine}`);
		await remove(t.to, messageId);
		await restore(t.to, messageId);

		expect(await changes(t.to)).toEqual([]);
	});

	it("records none for a schedule's message", async () => {
		const t = await sentAndWaiting();
		const job = word();
		const db = await pl.prisma();
		await db.cronJob.create({
			data: { threadId: t.to, name: "nightly", prompt: `look again ${job}`, schedule: "0 * * * *", recurring: true, nextAt: new Date(Date.now() - 1_000) },
		});
		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		const cron = pl.resolve(CronService);
		if (!cron) throw new Error("the app provides no CronService");
		// The cron pass writes a wake, the wake pass puts it in line; a pass already running makes `tick` a no-op.
		await eventually(
			async () => {
				await cron.tick();
				await (await pl.sessions()).process();
				return (await pl.api<Line>(`${threadPath(t.to)}/line`)).messages.some((m) => m.text.includes(job));
			},
			(there) => there,
			"the schedule's message to wait",
			20_000,
		);
		const { messageId } = await found(t.to, job);

		// A schedule's words are not the person's to edit: it can only be taken back and put back.
		await remove(t.to, messageId);
		await restore(t.to, messageId);

		expect(await changes(t.to)).toEqual([]);
	});
});

describe("the sender's agent", () => {
	it("is not woken, is told once at its next turn what the message now says, and not again", async () => {
		const t = await sentAndWaiting();
		// The other session's title and prompts are its own: only this sender must not be woken.
		const { acpSessionId } = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: t.from } });
		const mine = () => prompts().filter((p) => p.includes(acpSessionId as string)).length;
		const before = mine();
		expect(before).toBe(1);
		const text = `rewritten ${word()}`;

		await edit(t.to, t.messageId, text);
		await quiet();
		expect(mine()).toBe(before);

		const told = await nextPrompt(t.from);
		expect(told).toMatch(EDITED);
		expect(told).toContain(text);
		expect(told.match(/waiting message/g)).toHaveLength(1);
		expect(await nextPrompt(t.from)).not.toContain("waiting message");
	});

	it("is told in the run it already has, with the next message it gets", async () => {
		const t = await sentAndWaiting();
		const [now, next] = [word(), word()];
		await post(t.from, `work on ${now}`);
		await promptWith(now);
		const text = `rewritten ${word()}`;
		await edit(t.to, t.messageId, text);
		await post(t.from, `then ${next}`);
		release(now, next);

		const told = await promptWith(next);

		expect(told).toMatch(EDITED);
		expect(told).toContain(text);
		await becomes(t.from, "completed");
		expect(await nextPrompt(t.from)).not.toContain("waiting message");
	});

	it("is still told after a turn that was refused before it started", async () => {
		const t = await sentAndWaiting();
		await remove(t.to, t.messageId);
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const { FollowUpRefused } = await import("../../src/threads/dispatch/job-store.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
		const spy = vi.spyOn(dispatch, "borrowedCheckouts").mockRejectedValueOnce(new FollowUpRefused("Not now."));
		const res = await pl.fetchAs("POST", `${threadPath(t.from)}/messages`, { text: "refused", mode: "queue" });
		spy.mockRestore();
		expect(res.status).toBe(409);

		expect(await nextPrompt(t.from)).toMatch(REMOVED);
	});

	it("is told only of its own messages: the thread that was to get one hears nothing", async () => {
		const t = await sentAndWaiting();
		await pl.api(`${threadPath(t.to)}/cancel`, { method: "POST" });
		await becomes(t.to, "cancelled");
		await remove(t.to, t.messageId);

		expect(await nextPrompt(t.to)).not.toContain("waiting message");
	});

	it("is told of a removal", async () => {
		const t = await sentAndWaiting();
		await remove(t.to, t.messageId);
		await quiet();

		expect(await nextPrompt(t.from)).toMatch(REMOVED);
	});

	it("is told nothing of a message removed and put back before its next turn", async () => {
		const t = await sentAndWaiting();
		await remove(t.to, t.messageId);
		await restore(t.to, t.messageId);

		expect(await nextPrompt(t.from)).not.toContain("The user ");
	});

	it("is told after a restart in between, once", async () => {
		const t = await sentAndWaiting();
		const text = `rewritten ${word()}`;
		await edit(t.to, t.messageId, text);
		release(t.keyT);

		await pl.stop();
		await pl.boot();

		const told = await nextPrompt(t.from);
		expect(told).toMatch(EDITED);
		expect(told).toContain(text);
		expect(await nextPrompt(t.from)).not.toContain("waiting message");
	});
});
