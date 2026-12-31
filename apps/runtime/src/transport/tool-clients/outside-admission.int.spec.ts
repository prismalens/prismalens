// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's start or send is admitted once, and with its limits as they are when its turn is queued. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/wire/thread-paths";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { DispatchService } from "../../threads/dispatch/dispatch.service.js";
import { ThreadRunsService } from "../../threads/runs/thread-runs.service.js";
import { OutsideAdmission } from "./outside-admission.service.js";
import {
	activityOf,
	asNew,
	type Answered,
	type Caller,
	caller,
	everything,
	queuedTurn,
	resolved,
	restingThread,
	sendAs,
	setLimits,
	startAs,
	threadOf,
} from "./__fixtures__/admission.js";
import { advance, prisma } from "./__fixtures__/outside-apps.js";
import {
	bootOwnerApp,
	closeOwnerApp,
	pl,
} from "./__fixtures__/owner.js";

vi.setConfig({ testTimeout: 30_000 });

let app: Caller;
let other: Caller;

/** Dispatch is paused for the whole file: an admitted turn stays queued and no agent runs. */
beforeAll(async () => {
	await bootOwnerApp();
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code" },
	});
	app = await caller();
	other = await caller({}, "Codex");
}, 90_000);
afterAll(closeOwnerApp);
beforeEach(() => asNew(app, other));
afterEach(() => {
	vi.restoreAllMocks();
});

const sent = (threadId: string) => ({
	what: "sent",
	threadId,
	reason: null,
	count: 1,
});
const started = (threadId: string) => ({ ...sent(threadId), what: "started" });
const answer = (threadId: string, replayed: boolean) => ({
	state: "started",
	threadId,
	replayed,
});
const replays = (answers: Answered[]) =>
	answers.map((a) => ("state" in a ? a.replayed : a.code)).sort();

describe("the same request twice", () => {
	it("starts one thread with one turn and one line, and the second answers that thread as replayed", async () => {
		const before = await everything();
		const id = randomUUID();
		const first = await startAs(app, { text: "Read the rates" }, id);
		const threadId = threadOf(first);
		expect(first).toEqual(answer(threadId, false));
		const once = await everything();
		expect(await startAs(app, { text: "Read the rates" }, id)).toEqual(
			answer(threadId, true),
		);
		expect(await everything()).toEqual(once);
		expect(once.threads.length - before.threads.length).toBe(1);
		expect(once.jobs.length - before.jobs.length).toBe(1);
		expect((await queuedTurn(threadId))?.chat).toEqual({
			text: "Read the rates",
		});
		expect(await activityOf(app)).toEqual([started(threadId)]);
	});

	it("sends one message with one line, and the second answers the same thread as replayed", async () => {
		const threadId = await restingThread();
		const id = randomUUID();
		expect(await sendAs(app, threadId, { text: "And the queue?" }, id)).toEqual(
			answer(threadId, false),
		);
		const once = await everything();
		expect(await sendAs(app, threadId, { text: "And the queue?" }, id)).toEqual(
			answer(threadId, true),
		);
		expect(await everything()).toEqual(once);
		expect((await queuedTurn(threadId))?.resume).toMatchObject({
			text: "And the queue?",
			origin: { kind: "app", id: app.clientId },
		});
		expect(await activityOf(app)).toEqual([sent(threadId)]);
	});

	it("arriving at the same moment starts one thread, and neither call is refused", async () => {
		const before = await everything();
		const id = randomUUID();
		const answers = await Promise.all([
			startAs(app, {}, id),
			startAs(app, {}, id),
		]);
		expect(replays(answers)).toEqual([false, true]);
		const [threadId, second] = answers.map(threadOf);
		expect(second).toBe(threadId);
		const after = await everything();
		expect(after.threads.length - before.threads.length).toBe(1);
		expect(after.jobs.length - before.jobs.length).toBe(1);
		expect(await activityOf(app)).toEqual([started(threadId as string)]);
	});

	it("arriving at the same moment sends one message, and neither call is told busy", async () => {
		const threadId = await restingThread();
		const id = randomUUID();
		const answers = await Promise.all([
			sendAs(app, threadId, {}, id),
			sendAs(app, threadId, {}, id),
		]);
		expect(replays(answers)).toEqual([false, true]);
		expect(answers.map(threadOf)).toEqual([threadId, threadId]);
		expect((await queuedTurn(threadId))?.resume).toMatchObject({
			text: "Also check the queue",
		});
		expect(await activityOf(app)).toEqual([sent(threadId)]);
	});
});

describe("a request id used again", () => {
	it("with other words is a conflict for a start and for a send, and nothing is queued", async () => {
		const threadId = await restingThread();
		const [start, send] = [randomUUID(), randomUUID()];
		threadOf(await startAs(app, { text: "Read the rates" }, start));
		threadOf(await sendAs(app, threadId, { text: "And the queue?" }, send));
		const before = await everything();
		expect(await startAs(app, { text: "Read the errors" }, start)).toEqual({
			code: "request_id_conflict",
		});
		expect(await sendAs(app, threadId, { text: "And the pool?" }, send)).toEqual(
			{ code: "request_id_conflict" },
		);
		expect(await everything()).toEqual(before);
	});

	it("for a send to another thread is a conflict, and nothing is queued there", async () => {
		const [one, two] = [await restingThread(), await restingThread()];
		const id = randomUUID();
		threadOf(await sendAs(app, one, {}, id));
		const before = await everything();
		expect(await sendAs(app, two, {}, id)).toEqual({
			code: "request_id_conflict",
		});
		expect(await everything()).toEqual(before);
	});

	it("with the other tool is a conflict in both directions, and nothing is queued", async () => {
		const [one, two] = [await restingThread(), await restingThread()];
		const [start, send] = [randomUUID(), randomUUID()];
		threadOf(await startAs(app, { text: "Same words" }, start));
		threadOf(await sendAs(app, one, { text: "Same words" }, send));
		const before = await everything();
		expect(await sendAs(app, two, { text: "Same words" }, start)).toEqual({
			code: "request_id_conflict",
		});
		expect(await startAs(app, { text: "Same words" }, send)).toEqual({
			code: "request_id_conflict",
		});
		expect(await everything()).toEqual(before);
	});

	it("by another app starts that app's own thread", async () => {
		const id = randomUUID();
		const first = threadOf(await startAs(app, {}, id));
		const second = await startAs(other, {}, id);
		expect(second).toEqual(answer(threadOf(second), false));
		expect(threadOf(second)).not.toBe(first);
		expect(await activityOf(other)).toEqual([started(threadOf(second))]);
	});
});

/**
 * Runs `change` between a call's own checks and the transaction that queues its turn. A start's
 * last awaited public call there is `ThreadRunsService.startOrGet`, a send's `DispatchService.afterRestart`.
 */
function justBefore(tool: "start" | "send", change: () => Promise<void>) {
	if (tool === "start") {
		const service = resolved<ThreadRunsService>(ThreadRunsService);
		const real = service.startOrGet.bind(service);
		return vi.spyOn(service, "startOrGet").mockImplementationOnce(async (dto) => {
			await change();
			return real(dto);
		});
	}
	const service = resolved<DispatchService>(DispatchService);
	const real = service.afterRestart.bind(service);
	return vi
		.spyOn(service, "afterRestart")
		.mockImplementationOnce(async (id, reason) => {
			await change();
			return real(id, reason);
		});
}

let projects = 0;
const project = async () =>
	(await pl.projectWithRepo(`admission-${projects++}`)).id;

describe("limits the person changes after the call began", () => {
	const changes = [
		{
			change: "the level is lowered",
			code: "above_level",
			apply: () => setLimits(app, { level: "supervised" }),
		},
		{
			change: "the app may only look",
			code: "view_only",
			apply: () => setLimits(app, { scope: "view" }),
		},
		{
			change: "the project is taken away",
			code: "not_found",
			apply: () => setLimits(app, { projects: [] }),
		},
	] as const;

	it.each(
		changes.flatMap((c) =>
			(["start", "send"] as const).map((tool) => ({ ...c, tool })),
		),
	)(
		"refuse a $tool with $code when $change, leaving nothing but one refusal in its activity",
		async ({ tool, code, apply }) => {
			const projectId = await project();
			const threadId = await restingThread("auto", projectId);
			const before = await everything();
			const spy = justBefore(tool, apply);
			const got =
				tool === "start"
					? await startAs(app, { projectId, level: "auto" })
					: await sendAs(app, threadId);
			expect(spy).toHaveBeenCalledTimes(1);
			expect(got).toEqual({ code });
			expect(await everything()).toEqual(before);
			expect(
				(await activityOf(app)).map((l) => [l.what, l.reason, l.count]),
			).toEqual([["denied", code, 1]]);
		},
	);

	it("refuse a send with above_level when the thread's own level is raised past the app's limit", async () => {
		const threadId = await restingThread("auto");
		const raise = async () => {
			await prisma.thread.update({
				where: { id: threadId },
				data: { accessLevel: "full-access" },
			});
		};
		const before = await everything();
		const spy = justBefore("send", raise);
		expect(await sendAs(app, threadId)).toEqual({ code: "above_level" });
		expect(spy).toHaveBeenCalledTimes(1);
		expect(await everything()).toEqual({
			...before,
			threads: before.threads.map((t) =>
				t.id === threadId ? { ...t, accessLevel: "full-access" } : t,
			),
		});
		expect(
			(await activityOf(app)).map((l) => [l.what, l.reason, l.count]),
		).toEqual([["denied", "above_level", 1]]);
	});
});

describe("the level a message would run at", () => {
	it("counts beside the thread's stored one: above the app's limit it is refused, leaving nothing but one refusal in its activity", async () => {
		const threadId = await restingThread("auto");
		const before = await everything();
		const spy = vi
			.spyOn(resolved<DispatchService>(DispatchService), "followUpLevel")
			.mockReturnValueOnce("full-access");
		expect(await sendAs(app, threadId)).toEqual({ code: "above_level" });
		expect(spy).toHaveBeenCalledTimes(1);
		expect(await everything()).toEqual(before);
		expect(
			(await activityOf(app)).map((l) => [l.what, l.reason, l.count]),
		).toEqual([["denied", "above_level", 1]]);
	});
});

describe("a settled thread nothing was ever recorded in", () => {
	it("answers settled to a send without reopen, queues nothing, and takes one with it", async () => {
		const threadId = await restingThread();
		advance(1_000);
		await pl.api(`${threadPath(threadId)}/settle`, {
			method: "POST",
			body: { settled: true },
		});
		const { settledAt, lastActivityAt } =
			await prisma.thread.findUniqueOrThrow({ where: { id: threadId } });
		expect([settledAt, lastActivityAt]).toEqual([expect.any(Date), null]);
		// The send comes later than the settling, so its own time can't pass for the thread's last change.
		advance(1_000);
		const before = await everything();
		expect(await sendAs(app, threadId)).toEqual({ code: "settled" });
		expect(await everything()).toEqual(before);
		expect(await sendAs(app, threadId, { reopen: true })).toEqual(
			answer(threadId, false),
		);
	});
});

describe("a thread's stored level", () => {
	it.each([
		{ stored: null, name: "absent" },
		{ stored: "everything-goes", name: "one PrismaLens can't read" },
	])(
		"$name counts as full access: refused at Auto, admitted at full access",
		async ({ stored }) => {
			await setLimits(other, { level: "full-access" });
			const threadId = await restingThread(stored);
			const before = await everything();
			expect(await sendAs(app, threadId)).toEqual({ code: "above_level" });
			expect(await everything()).toEqual(before);
			expect(await sendAs(other, threadId)).toEqual(answer(threadId, false));
		},
	);
});

describe("finished requests past their age", () => {
	it.each([
		{ about: "that is still there", put: async (_id: string) => {} },
		{
			about: "deleted since, whose own threads may still send",
			put: async (id: string) => void (await prisma.thread.delete({ where: { id } })),
		},
		{
			about: "whose project was removed and can be added back",
			put: async (id: string) => {
				const project = await prisma.repository.create({
					data: { fullName: "acme/gone", url: "https://example.com/acme/gone", removedAt: new Date() },
				});
				await prisma.thread.update({ where: { id }, data: { repositoryId: project.id } });
			},
		},
	])("keeps the newest of an app and a thread $about, which is what its limit reaches by", async ({ put }) => {
		const threadId = await restingThread();
		await sendAs(app, threadId, {}, randomUUID());
		const request = await prisma.toolClientRequest.findFirstOrThrow({ where: { targetId: threadId } });
		const long = new Date(0);
		await prisma.toolClientRequest.update({ where: { id: request.id }, data: { createdAt: long, finishedAt: long } });
		await prisma.toolClientRequest.create({
			data: { ...request, id: randomUUID(), key: randomUUID(), createdAt: new Date(1), finishedAt: long },
		});
		await prisma.thread.update({ where: { id: threadId }, data: { status: "completed" } });
		await put(threadId);
		await resolved<OutsideAdmission>(OutsideAdmission).prune();
		const left = await prisma.toolClientRequest.findMany({ where: { targetId: threadId }, select: { createdAt: true } });
		expect(left).toEqual([{ createdAt: new Date(1) }]);
	});
});
