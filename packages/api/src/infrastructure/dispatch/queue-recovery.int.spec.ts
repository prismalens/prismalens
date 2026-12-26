// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A restart or a limit after a job went on to queued messages: the right one goes again. */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { InvestigationJobData, MessageOrigin } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fromPerson } from "./message-origin.js";

vi.setConfig({ testTimeout: 10_000 });

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-queue-recovery-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { InvestigationsService } = await import("../../modules/investigations/investigations.service.js");
const { attachmentsDir } = await import("../../modules/investigations/attachments.service.js");
const { DispatchService } = await import("./dispatch.service.js");
const { ThreadQueue, LIMIT_CUT } = await import("../queue/thread-queue.js");
const { runQueue } = await import("../queue/run-queue.js");

let prisma: InstanceType<typeof PrismaService>;
let investigations: InstanceType<typeof InvestigationsService>;
let queue: InstanceType<typeof ThreadQueue>;

beforeAll(async () => {
	const { getConfig } = await import("@prismalens/config");
	if (!getConfig().PRISMALENS_DB_URL.includes(env.root))
		throw new Error(`refusing to run: the config was read first (${getConfig().PRISMALENS_DB_URL})`);
	const { runMigrations } = await import("@prismalens/database/migrator");
	await runMigrations({ log: () => {} });
	prisma = new PrismaService();
	queue = new ThreadQueue(prisma);
	investigations = new InvestigationsService(prisma, {
		isResetting: () => false,
		resetGeneration: () => 0,
		resetSince: () => false,
	} as never);
});

afterAll(async () => {
	await prisma?.$disconnect();
	try {
		rmSync(env.root, { recursive: true, force: true, maxRetries: 3 });
	} catch {
		// Windows file lock
	}
});

beforeEach(async () => {
	await prisma.job.deleteMany();
	await prisma.investigation.deleteMany();
});

function dispatch(enabled = true) {
	const service = new DispatchService(
		{ publish: vi.fn(() => 0), subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })) } as never,
		{ attach: vi.fn() } as never,
		investigations,
		{
			resolveSelection: async (asked: { harness?: string }) => ({
				runnable: true,
				harness: asked.harness ?? "opencode",
				auto: false,
			}),
			checkedOutcome: () => null,
			getSettings: vi.fn(async () => ({})),
			effectiveChoice: vi.fn(async () => ({ accessLevel: "full" })),
			resumeAfterRestart: vi.fn(async () => enabled),
			resolveInstance: vi.fn(async () => ({})),
		} as never,
		{} as never,
		prisma,
		{} as never,
		{ isEnabled: vi.fn(async () => true), capture: vi.fn(async () => {}), captureFinished: vi.fn(async () => {}) } as never,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		queue,
	);
	vi.spyOn(service["dispatcher"], "tick").mockResolvedValue(undefined);
	vi.spyOn(service["dispatcher"], "start").mockImplementation(() => {});
	vi.spyOn(service, "previousGone").mockResolvedValue(true);
	return service;
}

async function boot(enabled = true) {
	const service = dispatch(enabled);
	await service.onModuleInit();
	await service.beforeApplicationShutdown();
	return service;
}

const person: MessageOrigin = { kind: "person" };
const schedule: MessageOrigin = { kind: "schedule", id: "cron-1", name: "nightly" };
const TURN = "6f1c2f9e-3f0a-4a54-9a51-0c2b9a8f0e11";
const FILE = { id: "3b0e6d1a-8a51-4a7a-9a07-1d3c5f9e2a10", name: "notes.txt", mimeType: "text/plain", size: 4 };
const QUOTE = {
	source: { threadId: "2a9d5b7e-6c1f-4f0b-8b3a-5e4d2c1b0a99", kind: "transcript" as const },
	text: "the quoted line",
};
const A_END = new Date("2026-03-01T12:00:00.000Z");
/** Runs `fn` with the clock at `when`. */
async function at(when: Date, fn: () => Promise<unknown>) {
	vi.useFakeTimers({ toFake: ["Date"], now: when });
	try {
		await fn();
	} finally {
		vi.useRealTimers();
	}
}
const standing = { status: "completed" as const, completedAt: "2026-03-01T11:00:00.000Z", error: null };

async function thread(data: Record<string, unknown> = {}) {
	return (
		await prisma.investigation.create({
			data: {
				kind: "chat",
				status: "running",
				liveTurn: "answer",
				harness: "opencode",
				acpSessionId: "ses_1",
				workspace: JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }),
				...data,
			},
		})
	).id;
}

/** A job that opened from the queue, claimed a minute ago and still running. */
async function openedJob(threadId: string, over: Partial<InvestigationJobData> = {}) {
	return prisma.job.create({
		data: {
			investigationId: threadId,
			status: "running",
			claimedAt: new Date(Date.now() - 60_000),
			payload: JSON.stringify({
				threadId,
				fromQueue: true,
				resume: { text: "", origin: person, mode: "queue", restore: standing },
				turn: { id: TURN, retries: 0 },
				...over,
			}),
		},
	});
}

const add = async (threadId: string, text: string, sender = person, extras?: object) =>
	(await prisma.$transaction((tx) => queue.add(tx, { threadId, text, sender, ...(extras ? { extras } : {}) }))).item;
const handOver = (threadId: string, jobId: string, turnSeq: number) =>
	queue.claim(threadId, { jobId, turnSeq, running: turnSeq > 1 });
const payload = async (threadId: string) =>
	JSON.parse((await prisma.job.findUniqueOrThrow({ where: { investigationId: threadId } })).payload) as InvestigationJobData;
const openAttempts = (itemId: string) => prisma.queueAttempt.count({ where: { itemId, turnEndedAt: null } });
const waiting = async (threadId: string) => (await queue.waiting(threadId)).map((i) => i.text);

/** The run's own record that its prompt went out. */
async function promptOut(investigationId: string) {
	const { _max } = await prisma.investigationEvent.aggregate({ where: { investigationId }, _max: { seq: true } });
	const seq = (_max.seq ?? 0) + 1;
	await prisma.investigationEvent.create({
		data: { investigationId, seq, branchId: "run", event: JSON.stringify({ kind: "turn_input", seq }) },
	});
}

/** A ran and ended, then B's prompt went out and the app was killed. */
async function killedDuringB() {
	const id = await thread();
	const job = await openedJob(id);
	const a = await add(id, "A, the first");
	const b = await add(id, "B, the second", schedule, {
		attachments: [FILE],
		quotes: [QUOTE],
		addendum: "As quoted: the quoted line",
	});
	await handOver(id, job.id, 1);
	await queue.ended({ jobId: job.id, turnSeq: 1 }, "done");
	await handOver(id, job.id, 2);
	await promptOut(id);
	return { id, job, a, b };
}

const messageB = (bId: string) => ({
	text: "B, the second",
	origin: schedule,
	messageId: bId,
	attachments: [{ ...FILE, path: join(attachmentsDir(), FILE.id) }],
	context: { quotes: [QUOTE], addendum: "As quoted: the quoted line" },
});

/** A ended; B still waits. */
async function killedBetween() {
	const id = await thread();
	const job = await openedJob(id);
	await add(id, "A, the first");
	await add(id, "B, the second", schedule);
	await handOver(id, job.id, 1);
	await at(A_END, () => queue.ended({ jobId: job.id, turnSeq: 1 }, "done"));
	return { id, job };
}

/** One of the run's own stored events. */
async function said(investigationId: string, event: { kind: string; [k: string]: unknown }) {
	const { _max } = await prisma.investigationEvent.aggregate({ where: { investigationId }, _max: { seq: true } });
	const seq = (_max.seq ?? 0) + 1;
	const base = { runId: investigationId, branchId: "run", path: [], seq, label: null, ts: A_END.toISOString() };
	await prisma.investigationEvent.create({
		data: { investigationId, seq, branchId: "run", event: JSON.stringify({ ...base, ...event }) },
	});
}
const input = (id: string) => said(id, { kind: "turn_input", inputId: randomUUID(), attempt: 1, chars: 1, partKinds: ["text"] });

// A turn's number is the number of its prompt's own event, as the engine writes them.
/** A's turn ended, then the agent took B, which was sent to the running thread and not through the queue. */
async function killedDuringDirect(received = false) {
	const id = await thread();
	const job = await openedJob(id);
	const a = await add(id, "A, the first");
	await add(id, "C, still waiting");
	await handOver(id, job.id, 2);
	await said(id, { kind: "operator_message", messageId: a.id, text: "A, the first", mode: "queue", delivered: true, origin: person });
	await input(id);
	await said(id, { kind: "message_received", messageIds: [a.id] });
	await queue.ended({ jobId: job.id, turnSeq: 2 }, "done");
	const b = randomUUID();
	await said(id, { kind: "operator_message", messageId: b, text: "B, sent directly", mode: "now", delivered: true, origin: person, attachments: [FILE] });
	await input(id);
	if (received) await said(id, { kind: "message_received", messageIds: [b] });
	return { id, b };
}

describe("after a kill", () => {
	it("during B, the job sends B with its sender, files, quotes and id, as attempt 1", async () => {
		const { id, b } = await killedDuringB();

		await boot();

		const data = await payload(id);
		expect(data.fromQueue).toBeUndefined();
		expect(data.resume).toMatchObject(messageB(b.id));
		expect(data.resume?.restart?.attempt).toBe(1);
	});

	it("between A's end and B's hand-over, the job opens from the queue with no text, after A's completed standing", async () => {
		const { id } = await killedBetween();

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([true, "", undefined]);
		expect(data.resume?.origin).toEqual(schedule);
		expect(data.resume?.restore).toEqual({ status: "completed", completedAt: A_END.toISOString(), error: null });
		expect(await waiting(id)).toEqual(["B, the second"]);
	});

	it("during a message sent past the queue after A's end, that message goes again with its file", async () => {
		const { id, b } = await killedDuringDirect();

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([undefined, "B, sent directly", b]);
		expect(data.resume?.origin).toEqual(person);
		expect(data.resume?.attachments).toEqual([{ ...FILE, path: join(attachmentsDir(), FILE.id) }]);
		expect(data.resume?.restart?.attempt).toBe(1);
		expect(await waiting(id)).toEqual(["C, still waiting"]);
	});

	it("after the agent read a message sent past the queue, the job goes on to the queue's next", async () => {
		const { id } = await killedDuringDirect(true);

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([true, "", undefined]);
		expect(await waiting(id)).toEqual(["C, still waiting"]);
	});

	it("during a turn of the agent's own, a message the queue had given it earlier does not go again", async () => {
		const id = await thread();
		const job = await openedJob(id);
		const a = await add(id, "A, the first");
		await handOver(id, job.id, 1);
		await input(id);
		await said(id, { kind: "operator_message", messageId: a.id, text: "A, the first", mode: "queue", delivered: true, origin: person });
		await queue.ended({ jobId: job.id, turnSeq: 1 }, "done");
		await input(id);

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([true, "", undefined]);
	});

	it("between the agent's receipt of A and the queue's record of it, A does not go again", async () => {
		const id = await thread();
		const job = await openedJob(id);
		const a = await add(id, "A, the first");
		await add(id, "B, the second");
		await handOver(id, job.id, 1);
		await input(id);
		await said(id, { kind: "message_received", messageIds: [a.id] });

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([true, "", undefined]);
		expect(data.resume?.restore).toEqual({ status: "completed", completedAt: A_END.toISOString(), error: null });
		expect(await openAttempts(a.id)).toBe(0);
		expect(await waiting(id)).toEqual(["B, the second"]);
	});

	it("before anything was handed over, the job is as it was and every message still waits", async () => {
		const id = await thread();
		await openedJob(id);
		await add(id, "A, the first");
		await add(id, "B, the second");

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([true, "", undefined]);
		expect(data.resume?.restore).toEqual(standing);
		expect(await waiting(id)).toEqual(["A, the first", "B, the second"]);
	});

	it("during B sent again, B goes again as attempt 2 with one open hand-over once sent", async () => {
		const { id, job, b } = await killedDuringB();
		await boot();
		// The recovered job runs: claimed again, its message handed over as the runner does it.
		await prisma.job.update({ where: { id: job.id }, data: { status: "running", claimedAt: new Date() } });
		await prisma.investigation.update({ where: { id }, data: { status: "running", liveTurn: "answer" } });
		const port = runQueue(queue, {
			threadId: id,
			jobId: job.id,
			signal: new AbortController().signal,
			again: { id: b.id, opens: false },
			onInterrupt: () => () => {},
		});
		await port.started([b.id], 3);
		await promptOut(id);
		expect(await openAttempts(b.id)).toBe(1);

		await boot();

		const data = await payload(id);
		expect(data.resume).toMatchObject(messageB(b.id));
		expect(data.resume?.restart?.attempt).toBe(2);
		expect(await openAttempts(b.id)).toBe(1);
	});

	it("a job from before the queue, with no hand-over, sends its own text again", async () => {
		const id = await thread();
		await openedJob(id, {
			fromQueue: undefined,
			resume: { text: "why?", mode: "queue", restore: standing },
		});
		await promptOut(id);

		await boot();

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([undefined, "why?", undefined]);
		expect(data.resume?.restart?.attempt).toBe(1);
	});

	it("with Resume after a restart off, Resume sends B", async () => {
		const { id, b } = await killedDuringB();
		const service = await boot(false);
		expect(await openAttempts(b.id)).toBe(1);

		await service.resumeInterrupted(id, TURN);

		expect((await payload(id)).resume).toMatchObject(messageB(b.id));
	});

	it("with Resume after a restart off, Resume after A's end goes on to the queue's next", async () => {
		const { id } = await killedBetween();
		const service = await boot(false);

		await service.resumeInterrupted(id, TURN);

		const data = await payload(id);
		expect([data.fromQueue, data.resume?.text, data.resume?.messageId]).toEqual([true, "", undefined]);
		expect(await waiting(id)).toEqual(["B, the second"]);
	});

	it("writes as undelivered the message the queue doesn't hold, and not the one it does", async () => {
		const id = await thread();
		await openedJob(id);
		const held = await add(id, "held");
		const lost = randomUUID();
		for (const [seq, messageId, text] of [
			[1, held.id, "held"],
			[2, lost, "lost"],
		] as const)
			await prisma.investigationEvent.create({
				data: {
					investigationId: id,
					seq,
					branchId: "run",
					event: JSON.stringify({
						kind: "message_queued",
						runId: id,
						branchId: "run",
						path: [],
						seq,
						label: null,
						ts: new Date().toISOString(),
						messageId,
						text,
						origin: person,
					}),
				},
			});

		await boot();

		const written = (await prisma.investigationEvent.findMany({ where: { investigationId: id }, orderBy: { seq: "asc" } }))
			.map((e) => JSON.parse(e.event) as { kind: string; messageId?: string; delivered?: boolean })
			.filter((e) => e.kind === "operator_message");
		expect(written.map((e) => [e.messageId, e.delivered])).toEqual([[lost, false]]);
	});
});

describe("the last message a job handed over", () => {
	it.each([
		{ end: "failed", overAt: null },
		{ end: LIMIT_CUT, overAt: null },
		{ end: "done", overAt: A_END },
		{ end: "stopped", overAt: A_END },
	])("that ended $end is over at: $overAt", async ({ end, overAt }) => {
		const id = await thread();
		const since = new Date(Date.now() - 60_000);
		const a = await add(id, "A");
		await handOver(id, "job-1", 1);
		await at(A_END, () => queue.ended({ jobId: "job-1", turnSeq: 1 }, end));

		const last = await queue.lastHandOver("job-1", since);

		expect([last?.item.id, last?.overAt]).toEqual([a.id, overAt]);
	});

	it("is not one that was given back", async () => {
		const id = await thread();
		const since = new Date(Date.now() - 60_000);
		const a = await add(id, "A");
		const b = await add(id, "B");
		await handOver(id, "job-1", 1);
		await queue.ended({ jobId: "job-1", turnSeq: 1 }, "done");
		expect((await handOver(id, "job-1", 2))?.id).toBe(b.id);
		expect(await queue.back(b.id)).toBe(true);

		expect((await queue.lastHandOver("job-1", since))?.item.id).toBe(a.id);
	});
});

describe("a limit's cut at the start", () => {
	/** A thread whose one message a limit cut, with a limit wake in `wake`, or none. */
	async function cut(status: string, wake: string | null) {
		const id = await thread({ status, liveTurn: status === "running" ? "answer" : null });
		const item = await add(id, "cut");
		await handOver(id, `job-${id}`, 1);
		await queue.ended({ jobId: `job-${id}`, turnSeq: 1 }, LIMIT_CUT);
		if (wake)
			await prisma.threadWake.create({
				data: { investigationId: id, kind: "limit", at: new Date(Date.now() + 3_600_000), reason: "usage limit", state: wake },
			});
		return item.id;
	}

	it.each([
		{ name: "drops one with no limit wake", status: "failed", wake: null, open: 0 },
		{ name: "drops one whose limit wake is done", status: "failed", wake: "done", open: 0 },
		{ name: "keeps one whose limit wake is pending", status: "failed", wake: "pending", open: 1 },
		{ name: "keeps one whose limit wake was skipped", status: "failed", wake: "skipped", open: 1 },
		{ name: "leaves a live thread's alone", status: "running", wake: null, open: 1 },
	])("$name", async ({ status, wake, open }) => {
		const item = await cut(status, wake);

		await boot();

		expect(await openAttempts(item)).toBe(open);
	});
});

describe("a new admission", () => {
	async function idleWithCut() {
		const id = await thread({ status: "failed", liveTurn: null, endReason: "limited" });
		const item = await add(id, "cut");
		await handOver(id, "job-1", 1);
		await queue.ended({ jobId: "job-1", turnSeq: 1 }, LIMIT_CUT);
		return { id, item };
	}

	it("closes the open hand-overs", async () => {
		const { id, item } = await idleWithCut();

		expect(await dispatch().resumeInvestigation(id, fromPerson("something new"), "queue")).toBe(true);

		expect(await openAttempts(item.id)).toBe(0);
	});

	it("that is the limit's own resume leaves them open and names the message", async () => {
		const { id, item } = await idleWithCut();

		expect(
			await dispatch().resumeInvestigation(id, fromPerson("cut"), "queue", "chat", [], {}, undefined, {
				again: item.id,
				cause: "limit",
			}),
		).toBe(true);

		expect(await openAttempts(item.id)).toBe(1);
		expect((await payload(id)).resume?.messageId).toBe(item.id);
	});
});

describe("a message sent again whose prompt never went out", () => {
	it.each([{ opens: true }, { opens: false }])("isn't put back to waiting (opens: $opens)", async ({ opens }) => {
		const id = await thread();
		const b = await add(id, "B");
		await handOver(id, "job-1", 1);
		const port = runQueue(queue, {
			threadId: id,
			jobId: "job-2",
			signal: new AbortController().signal,
			again: { id: b.id, opens },
			onInterrupt: () => () => {},
		});
		const claimed = opens ? (await port.claim())?.id : b.id;
		await port.started([b.id], 2);

		await port.ended([b.id], { sent: false, outcome: "failed" });

		expect(claimed).toBe(b.id);
		expect((await queue.item(b.id))?.state).toBe("handed_over");
		expect(await waiting(id)).toEqual([]);
	});
});
