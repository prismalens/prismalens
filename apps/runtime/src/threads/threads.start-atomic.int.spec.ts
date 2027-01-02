// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A thread start commits its files and its job together, so a failed queue leaves the draft sendable. */
import { randomUUID } from "node:crypto";
import { type CanonicalEvent, type ComposerDraft, messageRefId } from "@prismalens/wire";
import { Logger } from "../host/logger/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../test/scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 15_000 }); // 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();
const QUEUE_ERROR = "The thread could not be queued. Try again.";
const FILE_TEXT = "cart.txt: the cart total is wrong";

beforeAll(async () => {
	await pl.boot();
	// Nothing claims a job here: the tests read the jobs table as the start left it.
	await (await dispatcher()).stop();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
}, 60_000);

const dispatcher = async () => {
	const { DispatchService } = await import("./dispatch/dispatch.service.js");
	return pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"];
};

const raw = async () => (await import("../store/index.js")).prisma;
let repoId: string | undefined;
/** One local git project for the suite: its folder can be registered once. */
const projectId = async () => {
	if (!repoId) {
		repoId = (await pl.projectWithRepo("cart")).id;
	}
	return repoId;
};
const FAIL_JOBS = "fail_job_insert";
const failJobInsert = async () =>
	(await raw()).$executeRawUnsafe(
		`CREATE TRIGGER ${FAIL_JOBS} BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'forced job insert failure'); END`,
	);
const FAIL_EVENTS = "fail_event_insert";
const failEventInsert = async () =>
	(await raw()).$executeRawUnsafe(
		`CREATE TRIGGER ${FAIL_EVENTS} BEFORE INSERT ON thread_events BEGIN SELECT RAISE(ABORT, 'forced event insert failure'); END`,
	);
const healEventInsert = async () => (await raw()).$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAIL_EVENTS}`);
const healJobInsert = async () => (await raw()).$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAIL_JOBS}`);

type Said = { context: string | undefined; text: string };
/** Takes the lines `owns` names off one logger method; every other line still reaches the real logger. */
function takeLogs(target: { prototype: object }, method: "warn" | "error", owns: (said: Said) => boolean) {
	const proto = target.prototype as Record<string, (...args: unknown[]) => unknown>;
	const real = proto[method] as (...args: unknown[]) => unknown;
	const taken: string[] = [];
	const spy = vi.spyOn(proto, method).mockImplementation(function (
		this: { context?: string; getContext?: () => string | undefined },
		message: unknown,
		...rest: unknown[]
	) {
		const text = message instanceof Error ? `${message.name}: ${message.message}` : String(message);
		if (!owns({ context: this.getContext?.() ?? this.context, text })) return real.call(this, message, ...rest);
		taken.push(text);
	});
	return { taken, restore: () => spy.mockRestore() };
}

beforeEach(async () => {
	const prisma = await pl.prisma();
	await healJobInsert();
	await healEventInsert();
	await prisma.job.deleteMany();
	await prisma.thread.deleteMany();
	await prisma.attachment.deleteMany();
	await prisma.checkoutLease.deleteMany();
	await prisma.threadEvent.deleteMany();
	await prisma.repository.updateMany({ data: { workIn: null } });
	vi.restoreAllMocks();
});

afterEach(async () => {
	await healJobInsert();
	await healEventInsert();
});

/** A no-project draft with one uploaded file, saved as the composer saves it. */
async function seedDraft(
	text = "Read cart.txt",
	context: { quotes?: unknown[]; references?: unknown[] } = {},
) {
	const draftKey = randomUUID();
	const scope = `new:home:${randomUUID()}`;
	const file = await pl.upload(`/threads/drafts/${draftKey}/attachments`, FILE_TEXT, "cart");
	const draft = await pl.api<ComposerDraft>(`/drafts/${scope}`, {
		method: "PUT",
		body: {
			text,
			draftKey,
			attachments: [file.id],
			quotes: context.quotes ?? [],
			references: context.references ?? [],
			choice: {},
			baseRev: 0,
			generation: 0,
		},
	});
	const body = {
		subject: { kind: "none" },
		text,
		attachments: [file.id],
		attachmentsAt: [text.length],
		draftKey,
		draftScope: scope,
		draftRev: draft.rev,
		...(context.quotes ? { quotes: context.quotes } : {}),
		...(context.references ? { references: context.references } : {}),
	};
	return { draftKey, scope, file, draft, body };
}

const ATTACHMENT_GONE = "An attachment is not on this draft; attach it again.";
type Queued = {
	chat: {
		text: string;
		attachments: { id: string; name: string; at: number }[];
		context?: { quotes?: unknown[]; references?: unknown[]; addendum?: string };
	};
};
const queued = (payload: string) => JSON.parse(payload) as Queued;
const CITED_TEXT = "The pool max is 5; raise it.";
/** A finished thread with one agent message a draft can quote and cite. */
async function sourceThread() {
	const prisma = await pl.prisma();
	const { id } = await prisma.thread.create({
		data: { status: "completed", title: "Pool exhaustion", lastTurnOutcome: "answered" },
	});
	const events: CanonicalEvent[] = [
		{
			kind: "operator_message",
			runId: id,
			branchId: "main",
			path: [],
			seq: 0,
			ts: "2026-11-12T08:00:00.000Z",
			text: "Why is the pool exhausted?",
			mode: "queue",
			delivered: true,
		},
		{
			kind: "agent_step",
			runId: id,
			branchId: "main",
			path: [],
			seq: 1,
			ts: "2026-11-12T08:00:01.000Z",
			text: CITED_TEXT,
			toolCalls: [],
		},
	];
	for (const e of events)
		await prisma.threadEvent.create({
			data: { threadId: id, seq: e.seq, branchId: "main", event: JSON.stringify(e) },
		});
	const quotes = [
		{ source: { threadId: id, key: "main:1", seq: 1, kind: "transcript" }, text: CITED_TEXT },
	];
	const references = [{ kind: "message", id: messageRefId(id, "main:1"), label: "Pool answer" }];
	return { id, quotes, references };
}

const send = async (body: unknown) => {
	const res = await pl.fetchAs("POST", "/threads", body);
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const EMPTY = { threads: 0, jobs: 0, leases: 0, events: 0 };
const counts = async () => {
	const prisma = await pl.prisma();
	return {
		threads: await prisma.thread.count(),
		jobs: await prisma.job.count(),
		leases: await prisma.checkoutLease.count(),
		events: await prisma.threadEvent.count(),
	};
};

describe("Start: a job insertion failure leaves the same draft file sendable", () => {
	it("job insertion failure leaves the same draft file sendable", async () => {
		const prisma = await pl.prisma();
		const seeded = await seedDraft();
		await failJobInsert();

		const failed = await send(seeded.body);
		expect(failed.status).toBe(500);
		expect(failed.body).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: QUEUE_ERROR });

		// No thread, job or lease; the file is still the draft's and the draft is untouched.
		expect(await counts()).toEqual(EMPTY);
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seeded.file.id } })).toMatchObject({
			threadId: null,
			draftKey: seeded.draftKey,
		});
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({
			text: seeded.draft.text,
			rev: seeded.draft.rev,
			generation: 0,
			attachments: [seeded.file.id],
		});

		// The identical request, once the queue works again.
		await healJobInsert();
		const retried = await send(seeded.body);
		expect(retried.status).toBe(200);
		expect(retried.body).toMatchObject({ queued: true });
		const threadId = retried.body.threadId as string;
		const jobs = await prisma.job.findMany();
		expect(jobs.map((j) => [j.threadId, j.status])).toEqual([[threadId, "pending"]]);
		expect(retried.body.jobId).toBe(jobs[0]?.id);
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seeded.file.id } })).toMatchObject({
			threadId: threadId,
		});
		const { chat } = queued(jobs[0]?.payload ?? "{}");
		expect(chat.text).toBe(seeded.body.text);
		expect(chat.attachments).toMatchObject([
			{ id: seeded.file.id, name: "cart.txt", at: seeded.body.attachmentsAt[0] },
		]);
		// The send consumed the exact draft revision it came from.
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({ text: "", generation: 1 });
	}, 26_000); // 8.34 s under coverage on Linux CI; 3x (#1154)

	it("a start that works claims the file once, queues one job and consumes the draft", async () => {
		const prisma = await pl.prisma();
		const seeded = await seedDraft();
		const started = await send(seeded.body);
		expect(started.status).toBe(200);
		expect(started.body).toMatchObject({ queued: true });
		const threadId = started.body.threadId as string;
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1 });
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seeded.file.id } })).toMatchObject({
			threadId: threadId,
		});
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({ text: "", generation: 1 });
	});

	it("a retry keeps the file's position and the text the first request named", async () => {
		const prisma = await pl.prisma();
		const seeded = await seedDraft("Read cart.txt then fix the total");
		const body = { ...seeded.body, attachmentsAt: [4] };
		await failJobInsert();
		expect((await send(body)).status).toBe(500);
		await healJobInsert();
		const retried = await send(body);
		expect(retried.body).toMatchObject({ queued: true });
		const job = await prisma.job.findFirstOrThrow();
		const { chat } = queued(job.payload);
		expect(retried.body.jobId).toBe(job.id);
		expect(chat.text).toBe("Read cart.txt then fix the total");
		expect(chat.attachments).toMatchObject([{ id: seeded.file.id, at: 4 }]);
	});

	it("typing newer than the submitted revision survives a successful send", async () => {
		const seeded = await seedDraft();
		const newer = await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`, {
			method: "PUT",
			body: {
				text: "typed after send",
				draftKey: seeded.draftKey,
				attachments: [seeded.file.id],
				quotes: [],
				references: [],
				choice: {},
				baseRev: seeded.draft.rev,
				generation: 0,
			},
		});
		const started = await send(seeded.body);
		expect(started.body).toMatchObject({ queued: true });
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({
			text: "typed after send",
			rev: newer.rev,
			generation: 0,
		});
	});

	it("two starts racing for one file leave one thread, one job and nothing from the loser", async () => {
		const prisma = await pl.prisma();
		const seeded = await seedDraft();
		const [a, b] = await Promise.all([
			send(seeded.body),
			send({ ...seeded.body, text: "A different message", attachmentsAt: [0] }),
		]);
		const wins = [a, b].filter((r) => r.status === 200 && r.body.queued === true);
		const lost = [a, b].filter((r) => r.status !== 200);
		expect(wins).toHaveLength(1);
		expect(lost).toHaveLength(1);
		const winner = wins[0]?.body.threadId as string;
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1 });
		expect((await prisma.job.findFirstOrThrow()).threadId).toBe(winner);
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seeded.file.id } })).toMatchObject({
			threadId: winner,
		});
	});

	it("two simultaneous chats with their own files both start", async () => {
		const prisma = await pl.prisma();
		const one = await seedDraft("Read cart.txt");
		const two = await seedDraft("Read cart.txt");
		const [a, b] = await Promise.all([send(one.body), send(two.body)]);
		expect([a.status, b.status]).toEqual([200, 200]);
		expect([a.body.queued, b.body.queued]).toEqual([true, true]);
		expect(a.body.threadId).not.toBe(b.body.threadId);
		expect(await counts()).toMatchObject({ threads: 2, jobs: 2 });
		for (const [seed, res] of [
			[one, a],
			[two, b],
		] as const) {
			expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seed.file.id } })).toMatchObject({
				threadId: res.body.threadId,
			});
		}
	});

	it("thread metadata resolution failure leaves no thread and the file sendable", async () => {
		const prisma = await pl.prisma();
		const seeded = await seedDraft();
		const { DispatchService } = await import("./dispatch/dispatch.service.js");
		vi.spyOn(DispatchService.prototype, "threadRunOf").mockRejectedValueOnce(new Error("metadata unavailable"));
		const logs = takeLogs(
			Logger,
			"error",
			({ context, text }) => context === "ExceptionsHandler" && text === "metadata unavailable",
		);
		const failed = await send(seeded.body);
		logs.restore();
		expect(logs.taken).toEqual(["metadata unavailable"]);
		expect(failed).toEqual({ status: 500, body: { message: "Internal server error", statusCode: 500 } });
		expect(await counts()).toEqual(EMPTY);
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seeded.file.id } })).toMatchObject({
			threadId: null,
			draftKey: seeded.draftKey,
		});
		const retried = await send(seeded.body);
		expect(retried.body).toMatchObject({ queued: true });
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1 });
	});

	it("a relay failure after commit still returns the durable id, and one tick runs the job once", async () => {
		const seeded = await seedDraft();
		const { DispatchService } = await import("./dispatch/dispatch.service.js");
		const relay = vi.spyOn(DispatchService.prototype, "startAdmitted").mockImplementationOnce(() => {
			throw new Error("relay down");
		});
		const started = await send(seeded.body);
		expect(relay).toHaveBeenCalledTimes(1);
		expect(started.status).toBe(200);
		expect(started.body).toMatchObject({ queued: true });
		const threadId = started.body.threadId as string;
		const prisma = await pl.prisma();
		expect(await prisma.job.findMany({ where: { threadId: threadId } })).toHaveLength(1);
		// A restart: the loop starts again and claims the durable job.
		const loop = await dispatcher();
		loop.start();
		try {
			await eventually(
				() => prisma.job.findMany({ where: { threadId: threadId } }),
				(rows) => rows.length === 1 && rows[0]?.status !== "pending",
				"the durable job claimed once",
				30_000,
			);
		} finally {
			await loop.stop();
		}
		const jobs = await prisma.job.findMany({ where: { threadId: threadId } });
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.id).toBe(started.body.jobId);
		expect(jobs[0]?.attempts).toBe(1);
	});
});

describe("Start: guards and context", () => {
	it("a settings reset that lands after the job is queued refuses the start, says why, and rolls all of it back", async () => {
		const prisma = await pl.prisma();
		const seeded = await seedDraft();
		const { SettingsService } = await import("../host/settings/settings.service.js");
		const reset = vi.spyOn(SettingsService.prototype, "resetSince").mockReturnValue(true);
		const reply = "A reset is in progress. Wait for it to finish, then start the run again.";
		const logs = takeLogs(Logger, "error", ({ context, text }) => context === "ExceptionsHandler" && text === reply);
		const failed = await send(seeded.body);
		logs.restore();
		expect(logs.taken).toEqual([]);
		expect(failed).toMatchObject({ status: 409, body: { message: reply } });
		expect(await counts()).toEqual(EMPTY);
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: seeded.file.id } })).toMatchObject({
			threadId: null,
			draftKey: seeded.draftKey,
		});
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({
			rev: seeded.draft.rev,
			generation: 0,
		});
		reset.mockRestore();
		const retried = await send(seeded.body);
		expect(retried.body).toMatchObject({ queued: true });
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1 });
	});

	it("a start while a reset is still running is refused, says why, and creates nothing", async () => {
		const seeded = await seedDraft();
		const { SettingsService } = await import("../host/settings/settings.service.js");
		const resetting = vi.spyOn(SettingsService.prototype, "isResetting").mockReturnValue(true);
		const refused = await send(seeded.body);
		resetting.mockRestore();
		expect(refused).toMatchObject({
			status: 409,
			body: { message: "A reset is in progress. Wait for it to finish, then start the run again." },
		});
		expect(await counts()).toEqual(EMPTY);
	});

	it("a failed queue keeps the draft's quote and reference and records no citation; the retry sends and cites them once", async () => {
		const prisma = await pl.prisma();
		const source = await sourceThread();
		const seeded = await seedDraft("Why is the pool 5?", source);
		await failJobInsert();
		const failed = await send(seeded.body);
		expect(failed.body).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: QUEUE_ERROR });
		expect(await prisma.messageCitation.count()).toBe(0);
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({
			quotes: source.quotes,
			references: source.references,
			rev: seeded.draft.rev,
		});
		await healJobInsert();
		const retried = await send(seeded.body);
		expect(retried.body).toMatchObject({ queued: true });
		const threadId = retried.body.threadId as string;
		const job = await prisma.job.findFirstOrThrow({ where: { threadId: threadId } });
		expect(retried.body.jobId).toBe(job.id);
		const { chat } = queued(job.payload);
		expect(chat.context?.quotes).toMatchObject([
			{ source: { threadId: source.id, key: "main:1", kind: "transcript", seq: 1 }, text: CITED_TEXT },
		]);
		expect(chat.context?.references).toEqual(source.references);
		expect(chat.context?.addendum).toContain(`<<<CITED_MESSAGE`);
		expect(chat.context?.addendum).toContain(CITED_TEXT);
		expect(
			(await prisma.messageCitation.findMany()).map((c) => [c.threadId, c.sourceThreadId, c.sourceKey]),
		).toEqual([[threadId, source.id, "main:1"]]);
		expect(await pl.api<ComposerDraft>(`/drafts/${seeded.scope}`)).toMatchObject({ text: "", generation: 1 });
	});

	it("a citation failure after commit still returns the durable id; a repeat is refused and queues nothing", async () => {
		const prisma = await pl.prisma();
		const source = await sourceThread();
		const seeded = await seedDraft("Why is the pool 5?", source);
		const { ReferencesService } = await import("./references/references.service.js");
		const cite = vi.spyOn(ReferencesService.prototype, "cite").mockRejectedValueOnce(new Error("cite failed"));
		const started = await send(seeded.body);
		expect(cite).toHaveBeenCalledTimes(1);
		expect(started.status).toBe(200);
		expect(started.body).toMatchObject({ queued: true });
		const job = await prisma.job.findFirstOrThrow();
		expect(job.id).toBe(started.body.jobId);
		expect(job.threadId).toBe(started.body.threadId);
		expect(await prisma.messageCitation.count()).toBe(0);
		const again = await send(seeded.body);
		expect(again).toMatchObject({ status: 400, body: { code: "BAD_REQUEST", message: ATTACHMENT_GONE } });
		// The cited source thread is the other thread row.
		expect(await counts()).toMatchObject({ threads: 2, jobs: 1 });
	});

	it("a draft cleanup failure after commit still returns the durable id and a repeat makes no second job", async () => {
		const seeded = await seedDraft();
		const { DraftsService } = await import("./composer/drafts.service.js");
		const consume = vi.spyOn(DraftsService.prototype, "consume").mockRejectedValue(new Error("disk full"));
		const started = await send(seeded.body);
		expect(consume).toHaveBeenCalled();
		expect(started.status).toBe(200);
		expect(started.body).toMatchObject({ queued: true });
		const job = await (await pl.prisma()).job.findFirstOrThrow();
		expect(job.id).toBe(started.body.jobId);
		const again = await send(seeded.body);
		expect(again).toMatchObject({ status: 400, body: { code: "BAD_REQUEST", message: ATTACHMENT_GONE } });
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1 });
	});
});

describe("Start: a borrowed checkout", () => {
	const project = projectId;

	it("a job insertion failure takes no lease; the retry takes one", async () => {
		const repositoryId = await project();
		const body = { subject: { kind: "project", repositoryId }, text: "Rename the helper", workIn: "checkout" };
		await failJobInsert();
		const failed = await send(body);
		expect(failed.body).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: QUEUE_ERROR });
		expect(await counts()).toEqual(EMPTY);
		await healJobInsert();
		const retried = await send(body);
		expect(retried.body).toMatchObject({ queued: true });
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1, leases: 1 });
	});

	it.each([
		{ saved: null, picked: "checkout", next: "worktree" },
		{ saved: "checkout", picked: "worktree", next: "checkout" },
		{ saved: "worktree", picked: "checkout", next: "worktree" },
	])("picking $picked on a project saved as $saved applies to that thread only; the next one works in the $next", async ({
		saved,
		picked,
		next,
	}) => {
		const prisma = await pl.prisma();
		const repositoryId = await project();
		await prisma.repository.update({ where: { id: repositoryId }, data: { workIn: saved } });
		const settings = () => pl.api(`/repositories/${repositoryId}/settings`);
		const before = await settings();
		const started = async (over: Record<string, unknown>) => {
			const { status, body } = await send({
				subject: { kind: "project", repositoryId },
				text: "Rename the helper",
				...over,
			});
			expect(status).toBe(200);
			return prisma.checkoutLease.count({ where: { threadId: body.threadId as string } });
		};
		const leases = { checkout: 1, worktree: 0 } as Record<string, number>;
		expect(await started({ workIn: picked })).toBe(leases[picked]);
		expect(await settings()).toEqual(before);
		expect(await started({})).toBe(leases[next]);
	});
});

describe("Start: a project whose saved choice changes during preflight", () => {
	/** The saved Work in choice flips to a worktree after the thread's metadata resolves. */
	async function flipPreferenceDuringPreflight(repositoryId: string) {
		const prisma = await pl.prisma();
		await prisma.repository.update({ where: { id: repositoryId }, data: { workIn: "checkout" } });
		const { DispatchService } = await import("./dispatch/dispatch.service.js");
		const real = DispatchService.prototype.threadRunOf;
		vi.spyOn(DispatchService.prototype, "threadRunOf").mockImplementationOnce(async function (
			this: InstanceType<typeof DispatchService>,
			...args: Parameters<typeof real>
		) {
			const out = await real.apply(this, args);
			await prisma.repository.update({ where: { id: repositoryId }, data: { workIn: "worktree" } });
			return out;
		});
	}

	it("a start that relies on the saved choice is refused with a 409 and leaves nothing", async () => {
		const repositoryId = await projectId();
		await flipPreferenceDuringPreflight(repositoryId);
		const refused = await send({ subject: { kind: "project", repositoryId }, text: "Rename the helper" });
		expect(refused).toMatchObject({
			status: 409,
			body: { code: "CONFLICT", message: "The thread source changed. Refresh and try again." },
		});
		expect(await counts()).toEqual(EMPTY);
	});

	it("an explicit checkout choice ignores the flipped saved choice and starts with its lease and job", async () => {
		const repositoryId = await projectId();
		await flipPreferenceDuringPreflight(repositoryId);
		const started = await send({
			subject: { kind: "project", repositoryId },
			text: "Rename the helper",
			workIn: "checkout",
		});
		expect(started.status).toBe(200);
		expect(started.body).toMatchObject({ queued: true });
		expect(await counts()).toMatchObject({ threads: 1, jobs: 1, leases: 1 });
		expect((await (await pl.prisma()).job.findFirstOrThrow()).id).toBe(started.body.jobId);
	});
});

describe("Start: an agent-started child", () => {
	it("a job insertion failure leaves no child, no link and no started event on the parent", async () => {
		const prisma = await pl.prisma();
		await prisma.setting.upsert({
			where: { key: "threads.tree" },
			create: { key: "threads.tree", value: JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10 }) },
			update: { value: JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10 }) },
		});
		const repositoryId = await projectId();
		const parent = (await send({ subject: { kind: "project", repositoryId }, text: "Parent thread" })).body
			.threadId as string;
		await prisma.job.deleteMany();
		await prisma.threadEvent.deleteMany();
		const before = await counts();
		await failJobInsert();
		const logs = takeLogs(
			Logger,
			"warn",
			({ context, text }) => context === "PendingActions" && text === `pl_thread_start failed: ${QUEUE_ERROR}`,
		);
		const answer = await startChild(parent);
		logs.restore();
		expect(logs.taken).toEqual([`pl_thread_start failed: ${QUEUE_ERROR}`]);
		expect(answer.isError).toBe(true);
		expect(answer.text).toContain("pl_thread_start failed inside PrismaLens.");
		expect(answer.text).toContain('"error": "internal"');
		expect(await counts()).toEqual(before);
		expect(await prisma.thread.count({ where: { parentId: parent } })).toBe(0);
		await healJobInsert();
		const retried = await startChild(parent);
		expect(retried.isError).toBe(false);
		const children = await prisma.thread.findMany({ where: { parentId: parent } });
		expect(children).toHaveLength(1);
		expect(retried.text).toContain(`/threads/${children[0]?.id}`);
		expect(await prisma.job.count({ where: { threadId: children[0]?.id } })).toBe(1);
	});

	it("a timeline failure after the child commits still reports it started, with one durable job", async () => {
		const prisma = await pl.prisma();
		await prisma.setting.upsert({
			where: { key: "threads.tree" },
			create: { key: "threads.tree", value: JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10 }) },
			update: { value: JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10 }) },
		});
		const repositoryId = await projectId();
		const parent = (await send({ subject: { kind: "project", repositoryId }, text: "Parent thread" })).body
			.threadId as string;
		await failEventInsert();
		const logs = takeLogs(
			Logger,
			"warn",
			({ context, text }) => context === "ThreadTree" && text.startsWith(`Could not record a tree event on ${parent}: `),
		);
		const answer = await startChild(parent);
		logs.restore();
		expect(logs.taken).toHaveLength(1);
		expect(logs.taken[0]).toContain("Foreign key constraint violated");
		expect(answer.isError).toBe(false);
		const children = await prisma.thread.findMany({ where: { parentId: parent } });
		expect(children).toHaveLength(1);
		expect(answer.text).toContain(`/threads/${children[0]?.id}`);
		expect(await prisma.job.count({ where: { threadId: children[0]?.id } })).toBe(1);
	});
});

/** The parent's own pl_thread_start call through the MCP gateway. */
async function startChild(threadId: string) {
	const gateway = await pl.gateway();
	const lease = await gateway.lease(threadId, `prismalens-${threadId.slice(0, 8)}`, undefined, {
		subject: "none",
	});
	const res = await gateway.serve(
		threadId,
		new Request(`http://gateway/api/mcp/runs/${threadId}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${lease?.token}`,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "pl_thread_start",
					arguments: {
						title: "Check the database",
						brief: "Find why the db pool is exhausted; return the cause.",
						workspace: { kind: "same_project_fresh" },
						requestId: randomUUID(),
					},
				},
			}),
		}),
	);
	const text = await res.text();
	const data = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}");
	const result = (JSON.parse(data) as { result: { isError?: boolean; content: { text: string }[] } }).result;
	return { isError: result.isError === true, text: result.content[0]?.text ?? "" };
}
