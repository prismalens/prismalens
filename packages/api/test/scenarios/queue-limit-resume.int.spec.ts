// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A usage limit's resume on a thread with a message queue, through the running app. */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LIMIT_RESET_NOTE } from "../../src/modules/wakes/session.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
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
		await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Please inspect books fake-session:${sessionName}`, harness: "opencode" },
		})
	).investigationId;
}

async function queueOf() {
	const { ThreadQueue } = await import("../../src/infrastructure/queue/thread-queue.js");
	return pl.resolve<InstanceType<typeof ThreadQueue>>(ThreadQueue) as InstanceType<typeof ThreadQueue>;
}

/** Past the wake's next attempt, so one pass resumes it. */
async function fire(id: string) {
	const at = Date.parse((await limitOf(id))?.nextAttemptAt as string);
	const sessions = await pl.sessions();
	await sessions.process(new Date(at + 60_000));
	return { sessions, at: new Date(at + 60_000) };
}

const FILE = { id: randomUUID(), name: "cut-notes.txt", mimeType: "text/plain", size: 4 };
const QUOTE = { source: { threadId: randomUUID(), kind: "transcript" as const }, text: "the quoted line" };

describe("a limit's resume", () => {
	it("sends the note and only the cut message, with its files and quotes; a second pass sends nothing", async () => {
		const id = await startThread("limit-mid-turn");
		await pl.stopRecorded(id, 30_000);
		const { attachmentsDir } = await import("../../src/modules/investigations/attachments.service.js");
		mkdirSync(attachmentsDir(), { recursive: true });
		writeFileSync(join(attachmentsDir(), FILE.id), "note");
		const queue = await queueOf();
		const prisma = await pl.prisma();
		const add = (text: string, extras?: object) =>
			prisma.$transaction((tx) =>
				queue.add(tx, { threadId: id, text, sender: { kind: "schedule" }, ...(extras ? { extras } : {}) }),
			);
		const { item: cut } = await add("CUT-MESSAGE fake-session:success", {
			attachments: [FILE],
			quotes: [QUOTE],
			addendum: "ADDENDUM-OF-THE-QUOTE",
		});
		await queue.claim(id, { jobId: "job-cut", turnSeq: 2, running: false });
		await queue.ended({ jobId: "job-cut", turnSeq: 2 }, "usage_limit");
		const { item: later } = await add("STILL-WAITING");
		// Paused, so the resumed run takes nothing more and what waits can be seen.
		await prisma.investigation.update({ where: { id }, data: { pausedAt: new Date(), pausedCause: "stop" } });
		const before = prompts().length;

		const { sessions, at } = await fire(id);
		await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the resumed run to complete",
			20_000,
		);
		await sessions.process(at);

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
		expect((await queue.item(later.id))?.state).toBe("waiting");
		expect((await queue.item(cut.id))?.state).toBe("handed_over");
		expect((await events(id)).filter((e) => e.kind === "resumed")).toHaveLength(1);
	});

	it.each([
		{ name: "with nothing cut sends nothing, ends the wake and the thread is no longer limited", draft: null },
		{ name: "with nothing cut but a draft sends the draft", draft: "THE-DRAFT fake-session:success" },
	])("$name", async ({ draft }) => {
		const id = await startThread("limit-second-turn");
		await eventually(() => pl.investigation(id), (i) => i.status === "completed", "the first run", 20_000);
		await pl.api(`${threadPath(id)}/messages`, {
			method: "POST",
			body: { text: "From the queue", mode: "queue" },
		});
		// The first run's "completed" is still there until this turn starts.
		await eventually(
			() => pl.investigation(id),
			(i) => (i as { endReason?: string }).endReason === "limited",
			"the second turn to meet the limit",
			20_000,
		);
		await pl.stopRecorded(id, 30_000);
		const queue = await queueOf();
		const prisma = await pl.prisma();
		// The queue holds that message, its line in the thread names it, and its turn is recorded as ended.
		const { item } = await prisma.$transaction((tx) =>
			queue.add(tx, { threadId: id, text: "From the queue", sender: { kind: "schedule" } }),
		);
		const line = await prisma.investigationEvent.findFirstOrThrow({
			where: { investigationId: id, event: { contains: '"text":"From the queue"' } },
		});
		await prisma.investigationEvent.update({
			where: { id: line.id },
			data: { event: JSON.stringify({ ...JSON.parse(line.event), messageId: item.id }) },
		});
		await queue.claim(id, { jobId: "job-done", turnSeq: 2, running: false });
		await queue.ended({ jobId: "job-done", turnSeq: 2 }, "done");
		const wake = await prisma.threadWake.findFirstOrThrow({ where: { investigationId: id, kind: "limit", state: "pending" } });
		if (draft)
			await prisma.threadWake.update({
				where: { id: wake.id },
				data: { payload: JSON.stringify({ ...JSON.parse(wake.payload ?? "{}"), message: draft }) },
			});
		const fromThread = (text: string) =>
			prisma.threadMessage.create({
				data: { rootId: id, fromId: randomUUID(), toId: id, type: "message", text, state: "queued", requestId: randomUUID() },
			});
		if (draft) await fromThread("FROM-A-THREAD");
		const before = prompts().length;

		await fire(id);
		if (draft)
			await eventually(() => pl.investigation(id), (i) => i.status === "completed", "the draft's run", 20_000);

		const sent = prompts().slice(before, before + 1);
		const after = await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } });
		const thread = await prisma.investigation.findUniqueOrThrow({ where: { id } });
		expect(sent.map((p) => [p.includes("THE-DRAFT"), p.includes("From the queue"), p.includes("FROM-A-THREAD")])).toEqual(
			draft ? [[true, false, false]] : [],
		);
		expect([after.state, thread.endReason, thread.limitResetsAt]).toEqual([draft ? "done" : "cancelled", null, null]);

		// Nothing holds the thread now: what another thread sends next reaches the agent.
		if (!draft) await fromThread("FROM-A-THREAD fake-session:success");
		const { ThreadTreeService } = await import("../../src/modules/thread-tree/thread-tree.service.js");
		await (pl.resolve<InstanceType<typeof ThreadTreeService>>(ThreadTreeService) as InstanceType<typeof ThreadTreeService>).drain();
		await eventually(
			async () => prompts().slice(before + (draft ? 1 : 0)).filter((p) => p.includes("FROM-A-THREAD")).length,
			(n) => n === 1,
			"the other thread's message to go",
			20_000,
		);
	});
});
