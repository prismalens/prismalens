// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's send to a thread that can't take it: refused as `busy` with why, nothing stored. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	bootWithAgent,
	completed,
	promptsWith,
	row,
} from "../../../test/scenarios/support/outside-turns.js";
import { eventually } from "../../../test/scenarios/support/scenario-app.js";
import { closeOwnerApp, pl } from "./__fixtures__/owner.js";
import { type App, call, linkedIn, newApp, newId } from "./__fixtures__/thread-calls.js";

vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => {
	await bootWithAgent();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
}, 90_000);
afterAll(closeOwnerApp);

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

type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string }[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);
const got = (words: string) =>
	eventually(async () => promptsWith(words).length, (n) => n > 0, `the agent to get ${words}`, 30_000);
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 30_000);
const say = (id: string, text: string) =>
	pl.api<{ messageId?: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const send = (app: App, thread: string, text: string) =>
	call(app, "pl_thread_send", { requestId: newId(), thread, text });

/** A thread of the person's whose turn is running and holds until its word is released. */
async function held() {
	const key = word();
	const id = await pl.startChat(`${key} fake-session:queue-held`, "auto");
	await got(key);
	return { id, key };
}

/** Refused as busy for that reason, and the thread is left exactly as it was. */
async function refused(app: App, id: string, why: string) {
	const words = word();
	const before = { line: await waiting(id), status: (await row(id)).status };

	const answer = await send(app, id, `app ${words}`);

	expect([answer.isError, answer.error]).toEqual([true, "busy"]);
	expect(answer.text).toContain(why);
	await new Promise((r) => setTimeout(r, 1_500));
	expect({ line: await waiting(id), status: (await row(id)).status }).toEqual(before);
	expect(promptsWith(words)).toEqual([]);
}

describe("an app's send to a thread that can't take it", () => {
	it("is refused while the thread is working", async () => {
		const app = await newApp({}, "Working");
		const t = await held();
		await refused(app, t.id, "is running, and takes no message until its turn ends");
		release(t.key);
		await completed(t.id);
	});

	it("is refused while the thread waits for an answer", async () => {
		const app = await newApp({}, "Asking");
		const id = await pl.startChat(`${word()} fake-session:ask`);
		await eventually(async () => (await row(id)).awaitingApprovalAt, (at) => at !== null, "the ask", 30_000);
		await refused(app, id, "waits for the user's answer to a question");
		await stop(id);
	});

	it("is refused after the user stopped the thread", async () => {
		const app = await newApp({}, "Stopped by user");
		const t = await held();
		await stop(t.id);
		await becomes(t.id, "cancelled");
		await refused(app, t.id, "was stopped by the user");
	});

	it("is refused while other messages wait", async () => {
		const app = await newApp({}, "Waiting");
		const t = await held();
		const mine = `mine ${word()}`;
		await say(t.id, mine);
		const [{ messageId }] = (await lineOf(t.id)).messages;
		// Open for edit, so the line passes it by and the thread comes to rest with it waiting.
		await pl.api(`${threadPath(t.id)}/messages/${messageId}/edit`, { method: "POST", body: { replaces: null } });
		release(t.key);
		await completed(t.id);
		expect([await waiting(t.id), (await lineOf(t.id)).paused]).toEqual([[mine], null]);
		await refused(app, t.id, "has other messages waiting, which go first");
	});

	it("is refused while the thread waits for a usage limit to end", async () => {
		const app = await newApp({}, "Limit");
		const id = await pl.startChat(`${word()} fake-session:queue-limit`, "auto");
		await completed(id);
		await say(id, `From the queue ${word()}`);
		await eventually(async () => (await row(id)).endReason, (r) => r === "limited", "the limit", 30_000);
		await pl.stopRecorded(id, 30_000);
		await refused(app, id, "waits for its agent's usage limit to end");
	});

	it("after the app's own Stop: the next message starts a turn, the one after is refused, and what waited stays held", async () => {
		const app = await newApp({}, "Own stop");
		const first = word();
		const started = await call(app, "pl_thread_start", {
			requestId: newId(),
			title: "Look at the pool",
			text: `${first} fake-session:queue-held`,
		});
		const [id] = linkedIn(started.text);
		if (!id) throw new Error(`not started: ${started.text}`);
		await got(first);
		const mine = `mine ${word()}`;
		await say(id, mine);
		const stopped = await call(app, "pl_thread_stop", { requestId: newId(), threads: [id] });
		expect(stopped.text.split("\n")[0]).toBe("1 stopped.");
		await becomes(id, "cancelled");

		const next = word();
		expect((await send(app, id, `next ${next}`)).error).toBeNull();
		await got(next);
		release(next);
		await completed(id);

		await refused(app, id, "is stopped, and takes messages again once the user presses Continue");
		expect([await waiting(id), (await lineOf(id)).paused?.cause]).toEqual([[mine], "stop"]);
	});
});
