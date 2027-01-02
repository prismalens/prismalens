// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A usage limit's resume on a thread with a message queue, through the running app. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { addToLine, claimQueued, deliverThreadMessages, draftOnWake, endQueuedTurn, linkStoredLineToMessage, pauseLine, queueThreadMessage, readPendingLimitWake, readQueuedMessage, readThreadRow, readWake, runWakePass, storeAttachmentFile, wakeNotes } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();

let LIMIT_RESET_NOTE = "";

beforeAll(async () => {
	await pl.boot();
	({ LIMIT_RESET_NOTE } = await wakeNotes());
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

type Event = { kind: string; [k: string]: unknown };
const events = async (id: string) => (await pl.api<{ events: Event[] }>(`${threadPath(id)}/events?limit=200`)).events;
const limitOf = async (id: string) =>
	(await pl.api<{ session: { limit?: { nextAttemptAt?: string } } }>(`${threadPath(id)}`)).session.limit;

function prompts(): string[] {
	return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8").split("\n").filter(Boolean);
}

async function startThread(sessionName: string) {
	return (
		await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Please inspect books fake-session:${sessionName}`, harness: "opencode" },
		})
	).threadId;
}

/** Past the wake's next attempt, so one pass resumes it. */
async function fire(id: string) {
	const at = Date.parse((await limitOf(id))?.nextAttemptAt as string);
	await runWakePass(pl, new Date(at + 60_000));
	return { at: new Date(at + 60_000) };
}

const FILE = { id: randomUUID(), name: "cut-notes.txt", mimeType: "text/plain", size: 4 };
const QUOTE = { source: { threadId: randomUUID(), kind: "transcript" as const }, text: "the quoted line" };

describe("a limit's resume", () => {
	it("sends the note and only the cut message, with its files and quotes; a second pass sends nothing", async () => {
		const id = await startThread("limit-mid-turn");
		await pl.stopRecorded(id, 30_000);
		await storeAttachmentFile(FILE.id, "note");
		const add = (text: string, extras?: object) =>
			addToLine(pl, { threadId: id, text, sender: { kind: "schedule" }, ...(extras ? { extras } : {}) });
		const { item: cut } = await add("CUT-MESSAGE fake-session:success", {
			attachments: [FILE],
			quotes: [QUOTE],
			addendum: "ADDENDUM-OF-THE-QUOTE",
		});
		await claimQueued(pl, id, { jobId: "job-cut", turnSeq: 2, running: false });
		await endQueuedTurn(pl, { jobId: "job-cut", turnSeq: 2 }, "usage_limit");
		const { item: later } = await add("STILL-WAITING");
		// Paused, so the resumed run takes nothing more and what waits can be seen.
		await pauseLine(pl, id);
		const before = prompts().length;

		const { at } = await fire(id);
		await eventually(
			() => pl.thread(id),
			(i) => i.status === "completed",
			"the resumed run to complete",
			20_000,
		);
		await runWakePass(pl, at);

		const sent = prompts().slice(before);
		expect(sent).toHaveLength(1);
		const receipt = (await events(id)).filter((e) => e.kind === "operator_message" && e.messageId === cut.id).at(-1);
		expect([receipt?.quotes, receipt?.delivered]).toEqual([[QUOTE], true]);
		const missing = [LIMIT_RESET_NOTE.split("\n")[0], "CUT-MESSAGE", "ADDENDUM-OF-THE-QUOTE", FILE.name].filter(
			(part) => !sent[0]?.includes(JSON.stringify(part).slice(1, -1)),
		);
		expect(missing).toEqual([]);
		expect(sent[0]).not.toContain("STILL-WAITING");
		expect(sent[0]).not.toContain("Please inspect books");
		expect((await readQueuedMessage(pl, later.id))?.state).toBe("waiting");
		expect((await readQueuedMessage(pl, cut.id))?.state).toBe("handed_over");
		expect((await events(id)).filter((e) => e.kind === "resumed")).toHaveLength(1);
	});

	it.each([
		{ name: "with nothing cut sends nothing, ends the wake and the thread is no longer limited", draft: null },
		{ name: "with nothing cut but a draft sends the draft", draft: "THE-DRAFT fake-session:success" },
	])("$name", async ({ draft }) => {
		const id = await startThread("limit-second-turn");
		await eventually(() => pl.thread(id), (i) => i.status === "completed", "the first run", 20_000);
		await pl.api(`${threadPath(id)}/messages`, {
			method: "POST",
			body: { text: "From the queue", mode: "queue" },
		});
		// The first run's "completed" is still there until this turn starts.
		await eventually(
			() => pl.thread(id),
			(i) => (i as { endReason?: string }).endReason === "limited",
			"the second turn to meet the limit",
			20_000,
		);
		await pl.stopRecorded(id, 30_000);
		// The queue holds that message, its line in the thread names it, and its turn is recorded as ended.
		const { item } = await addToLine(pl, { threadId: id, text: "From the queue", sender: { kind: "schedule" } });
		await linkStoredLineToMessage(pl, id, "From the queue", item.id);
		await claimQueued(pl, id, { jobId: "job-done", turnSeq: 2, running: false });
		await endQueuedTurn(pl, { jobId: "job-done", turnSeq: 2 }, "done");
		const wake = await readPendingLimitWake(pl, id);
		if (draft)
			await draftOnWake(pl, wake, draft);
		const fromThread = (text: string) => queueThreadMessage(pl, id, text);
		if (draft) await fromThread("FROM-A-THREAD");
		const before = prompts().length;

		await fire(id);
		if (draft)
			await eventually(() => pl.thread(id), (i) => i.status === "completed", "the draft's run", 20_000);

		const sent = prompts().slice(before, before + 1);
		const after = await readWake(pl, wake.id);
		const thread = await readThreadRow(pl, id);
		expect(sent.map((p) => [p.includes("THE-DRAFT"), p.includes("From the queue"), p.includes("FROM-A-THREAD")])).toEqual(
			draft ? [[true, false, false]] : [],
		);
		expect([after.state, thread.endReason, thread.limitResetsAt]).toEqual([draft ? "done" : "cancelled", null, null]);

		// Nothing holds the thread now: what another thread sends next reaches the agent.
		if (!draft) await fromThread("FROM-A-THREAD fake-session:success");
		await deliverThreadMessages(pl);
		await eventually(
			async () => prompts().slice(before + (draft ? 1 : 0)).filter((p) => p.includes("FROM-A-THREAD")).length,
			(n) => n === 1,
			"the other thread's message to go",
			20_000,
		);
	});
});
