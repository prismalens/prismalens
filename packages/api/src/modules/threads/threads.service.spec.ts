// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadsController } from "./threads.controller.js";
import { ThreadsService, threadView } from "./threads.service.js";

const REPO = "11111111-1111-4111-8111-111111111111";
const SERVICE = "22222222-2222-4222-8222-222222222222";
const DRAFT = "33333333-3333-4333-8333-333333333333";
const RUN = "44444444-4444-4444-8444-444444444444";
const TX = {
	tx: true,
	repository: {
		findUnique: vi.fn(async () => ({
			id: REPO,
			plain: false,
			url: "/code/shop",
			updatedAt: row().updatedAt,
		})),
	},
	investigation: {
		findMany: vi.fn(async (): Promise<unknown[]> => []),
	},
};

const row = (over: Record<string, unknown> = {}) => ({
	id: RUN,
	incidentId: null,
	serviceId: null,
	scheduleId: null,
	repositoryId: REPO,
	status: "running",
	kind: "chat",
	title: "Rename the retry helper",
	accessLevel: "auto-edits",
	harness: "claude-code",
	model: null,
	effort: null,
	startedAt: null,
	completedAt: null,
	error: null,
	awaitingApprovalAt: null,
	origin: "local",
	schemaVersion: 1,
	createdAt: new Date("2026-11-03T00:00:00Z"),
	updatedAt: new Date("2026-11-03T00:00:00Z"),
	...over,
});

describe("ThreadsService (#1020)", () => {
	const thread = {
		subject: "project" as const,
		repositoryId: REPO,
		serviceId: null,
		name: "shop",
		repos: [],
	};
	let prisma: {
		repository: { findUnique: ReturnType<typeof vi.fn> };
		service: { findUnique: ReturnType<typeof vi.fn> };
		threadWake: { updateMany: ReturnType<typeof vi.fn> };
		prWatch: { deleteMany: ReturnType<typeof vi.fn> };
		investigation: {
			findMany: ReturnType<typeof vi.fn>;
			findUnique: ReturnType<typeof vi.fn>;
			updateMany: ReturnType<typeof vi.fn>;
		};
	};
	let compose: ReturnType<typeof vi.fn>;
	let investigations: { startOrGet: ReturnType<typeof vi.fn> };
	let dispatch: {
		threadRunOf: ReturnType<typeof vi.fn>;
		enqueueThreadJob: ReturnType<typeof vi.fn>;
		startAdmitted: ReturnType<typeof vi.fn>;
	};
	let harness: {
		getSettings: ReturnType<typeof vi.fn>;
		resolveSelection: ReturnType<typeof vi.fn>;
		ensureReady: ReturnType<typeof vi.fn>;
	};
	let attachments: {
		checkDraft: ReturnType<typeof vi.fn>;
		claimDraft: ReturnType<typeof vi.fn>;
	};
	let integrations: { getIntegrationsForService: ReturnType<typeof vi.fn> };
	let lifecycle: {
		block: ReturnType<typeof vi.fn>;
		descendants: ReturnType<typeof vi.fn>;
		preview: ReturnType<typeof vi.fn>;
		stopRunning: ReturnType<typeof vi.fn>;
		endProcesses: ReturnType<typeof vi.fn>;
		liveCount: ReturnType<typeof vi.fn>;
	};
	const service = () =>
		new ThreadsService(
			prisma as never,
			investigations as never,
			dispatch as never,
			harness as never,
			attachments as never,
			integrations as never,
			{ consume: async () => "none", withDrafts: async () => new Set() } as never,
			{ compose, cite: async () => undefined } as never,
			{ rowGlyphs: async () => new Map() } as never,
			lifecycle as never,
		);

	beforeEach(() => {
		compose = vi.fn(async () => undefined);
		lifecycle = {
			block: vi.fn(async (id: string) => [id]),
			descendants: vi.fn(async () => []),
			preview: vi.fn(async () => ({
				wakes: 0,
				watches: 0,
				crons: 0,
				children: 0,
				running: 0,
				worktrees: [],
			})),
			stopRunning: vi.fn(async () => {}),
			endProcesses: vi.fn(async () => 0),
			liveCount: vi.fn(async () => 0),
		};
		prisma = {
			threadWake: { updateMany: vi.fn(async () => ({ count: 0 })) },
			prWatch: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			repository: {
				findUnique: vi.fn(async () => ({
					id: REPO,
					plain: false,
					url: "/code/shop",
					updatedAt: row().updatedAt,
				})),
			},
			service: { findUnique: vi.fn(async () => ({ id: SERVICE })) },
			investigation: {
				findMany: vi.fn(async () => [row()]),
				findUnique: vi.fn(async () => ({ updatedAt: row().updatedAt })),
				updateMany: vi.fn(async () => ({ count: 1 })),
			},
		};
		investigations = {
			startOrGet: vi.fn(
				async (dto: { onCreate?: (tx: unknown, id: string) => Promise<void> }) => {
					await dto.onCreate?.(TX, RUN);
					return { investigation: { id: RUN }, created: true };
				},
			),
		};
		dispatch = {
			threadRunOf: vi.fn(async () => thread),
			enqueueThreadJob: vi.fn(async () => "job-1"),
			startAdmitted: vi.fn(async () => {}),
		};
		harness = {
			getSettings: vi.fn(async () => ({})),
			resolveSelection: vi.fn(async () => ({
				runnable: true,
				harness: "claude-code",
			})),
			ensureReady: vi.fn(async () => ({ ready: true })),
		};
		attachments = {
			checkDraft: vi.fn(async () => {}),
			claimDraft: vi.fn(async () => [
				{ id: "f1", name: "a.txt", mimeType: "text/plain", size: 1, path: "/x" },
			]),
		};
		integrations = {
			getIntegrationsForService: vi.fn(async () => [{ connectionId: "c1" }]),
		};
	});

	it("starts a project report and queues its brief without a chat", async () => {
		await service().start({ subject: { kind: "project", repositoryId: REPO }, text: "Inspect latency", kind: "report" } as never);
		expect(investigations.startOrGet).toHaveBeenCalledWith(expect.objectContaining({ kind: "report" }));
		const [job, tx] = dispatch.enqueueThreadJob.mock.calls[0] ?? [];
		expect(tx).toBe(TX);
		expect(job).toMatchObject({ kind: "report", brief: "Inspect latency", thread });
		expect(job).not.toHaveProperty("chat");
		expect(dispatch.startAdmitted).toHaveBeenCalledWith(RUN);
	});

	it("queues a report with its message context as briefContext and no chat", async () => {
		const context = { references: [{ kind: "file", id: "src/db.ts", label: "db.ts" }], addendum: "See db.ts" };
		compose.mockResolvedValue(context);
		await service().start({ subject: { kind: "none" }, text: "Inspect latency", kind: "report", references: context.references } as never);
		const job = dispatch.enqueueThreadJob.mock.calls[0]?.[0];
		expect(job).toMatchObject({ kind: "report", brief: "Inspect latency", briefContext: context });
		expect(job).not.toHaveProperty("chat");
	});

	it("starts a project chat with no incident, its own run, the project's code and the draft's files", async () => {
		const out = await service().start({
			subject: { kind: "project", repositoryId: REPO },
			text: "Rename the retry helper",
			accessLevel: "auto-edits",
			harness: "claude-code",
			draftKey: DRAFT,
			attachments: ["f1"],
		});
		expect(out).toEqual({ investigationId: RUN, jobId: "job-1", queued: true });
		expect(investigations.startOrGet).toHaveBeenCalledWith(
			expect.objectContaining({
				incidentId: null,
				repositoryId: REPO,
				kind: "chat",
				title: "Rename the retry helper",
				accessLevel: "auto-edits",
			}),
		);
		expect(attachments.checkDraft).toHaveBeenCalledWith(DRAFT, ["f1"]);
		expect(attachments.claimDraft).toHaveBeenCalledWith(DRAFT, ["f1"], RUN, TX);
		const [job, tx] = dispatch.enqueueThreadJob.mock.calls[0] ?? [];
		expect(tx).toBe(TX);
		expect(job).toMatchObject({
			incidentId: null,
			threadId: RUN,
			thread,
			kind: "chat",
			harness: "claude-code",
			chat: { text: "Rename the retry helper", attachments: [{ id: "f1" }] },
		});
		expect(job.alerts).toBeUndefined();
		expect(dispatch.startAdmitted).toHaveBeenCalledWith(RUN);
		expect(integrations.getIntegrationsForService).not.toHaveBeenCalled();
	});

	it("queues the agent admission picked and the access level the client sent, even when a check since ranks another agent first (#1215)", async () => {
		harness.resolveSelection
			.mockResolvedValueOnce({ runnable: true, harness: "claude-code", auto: true })
			.mockResolvedValue({ runnable: true, harness: "codex", auto: true });
		await service().start({
			subject: { kind: "project", repositoryId: REPO },
			text: "Rename the retry helper",
			accessLevel: "full-access",
		});
		expect(harness.resolveSelection).toHaveBeenCalledTimes(1);
		expect(harness.resolveSelection).toHaveBeenCalledWith(expect.anything(), { personStarted: true });
		expect(dispatch.enqueueThreadJob.mock.calls[0]?.[0]).toMatchObject({
			harness: "claude-code",
			accessLevel: "full-access",
		});
	});

	it("runs a side question's job tool-free and a fork's job with tools (#1101 sheet §2)", async () => {
		Object.assign(TX.investigation, { update: vi.fn(async () => ({})) });
		const place = (role: string) => ({
			parentId: REPO,
			rootId: REPO,
			role,
			depth: 1,
			title: "Why did the canary pass?",
			actionId: DRAFT,
			origin: { kind: "person" as const },
		});
		const input = {
			subject: { kind: "none" as const },
			text: "Why did the canary pass?",
			harness: "claude-code" as const,
		};
		await service().start(input, place("side question"));
		await service().start(input, place("fork"));
		const [side, fork] = dispatch.enqueueThreadJob.mock.calls.map((c) => c[0]);
		expect(side.toolFree).toBe(true);
		expect(fork.toolFree).toBeUndefined();
	});

	it("queues a person's fork and side question as person-started, an agent's child not, each in an agent worktree", async () => {
		Object.assign(TX.investigation, { update: vi.fn(async () => ({})) });
		const place = (role: string | null, rootId: string | null) => ({
			parentId: REPO,
			rootId,
			role,
			depth: 1,
			title: "Why did the canary pass?",
			actionId: DRAFT,
			origin: { kind: "person" as const },
		});
		const input = {
			subject: { kind: "none" as const },
			text: "Why did the canary pass?",
			harness: "claude-code" as const,
		};
		await service().start(input, place("fork", null));
		await service().start(input, place("side question", null));
		await service().start(input, place(null, REPO));
		const [fork, side, child] = dispatch.enqueueThreadJob.mock.calls.map(
			(c) => c[0],
		);
		expect(fork).toMatchObject({
			startedBy: "person",
			thread: { byAgent: true },
		});
		expect(side).toMatchObject({
			startedBy: "person",
			thread: { byAgent: true },
		});
		expect(child).toMatchObject({ thread: { byAgent: true } });
		expect(child).not.toHaveProperty("startedBy", "person");
	});

	it("gives a service chat the service's connections, and a no-subject chat nothing", async () => {
		await service().start({
			subject: { kind: "service", serviceId: SERVICE },
			text: "Why is p99 up?",
		});
		expect(investigations.startOrGet).toHaveBeenCalledWith(
			expect.objectContaining({ serviceId: SERVICE }),
		);
		expect(dispatch.enqueueThreadJob.mock.calls[0]?.[0]).toMatchObject({
			connectionIds: ["c1"],
		});
		await service().start({ subject: { kind: "none" }, text: "hello" });
		expect(dispatch.threadRunOf.mock.lastCall?.[0]).toEqual({
			repositoryId: null,
			serviceId: null,
			helperPlace: null,
		});
		expect(
			dispatch.enqueueThreadJob.mock.calls[1]?.[0].connectionIds,
		).toBeUndefined();
	});

	it("refuses a second live thread in a plain folder, inside the admitting transaction (#1020)", async () => {
		TX.repository.findUnique.mockResolvedValueOnce({
			id: REPO,
			plain: true,
			url: "/code/notes",
			updatedAt: row().updatedAt,
		});
		TX.investigation.findMany.mockResolvedValueOnce([
			{ repository: { url: "/code/notes" } },
		]);
		await expect(
			service().start({
				subject: { kind: "project", repositoryId: REPO },
				text: "Tidy the notes",
				harness: "claude-code",
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(TX.investigation.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ id: { not: RUN } }),
			}),
		);
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
	});

	it("keeps a helper's page on a no-subject run and its job, and drops it on any other subject", async () => {
		await service().start({
			subject: { kind: "none" },
			text: "hi",
			place: "services",
		});
		expect(investigations.startOrGet).toHaveBeenLastCalledWith(
			expect.objectContaining({ helperPlace: "services" }),
		);
		expect(dispatch.threadRunOf.mock.lastCall?.[0]).toEqual({
			repositoryId: null,
			serviceId: null,
			helperPlace: "services",
		});
		await service().start({
			subject: { kind: "project", repositoryId: REPO },
			text: "hi",
			place: "services",
		});
		expect(
			investigations.startOrGet.mock.lastCall?.[0].helperPlace,
		).toBeUndefined();
		expect(dispatch.threadRunOf.mock.lastCall?.[0]).toEqual({
			repositoryId: REPO,
			serviceId: null,
			helperPlace: null,
		});
	});

	it("refuses before writing anything: a missing project or service, files with no draft, an agent that cannot run", async () => {
		prisma.repository.findUnique.mockResolvedValueOnce(null);
		await expect(
			service().start({
				subject: { kind: "project", repositoryId: REPO },
				text: "x",
			}),
		).rejects.toThrow(/Project not found/);
		prisma.service.findUnique.mockResolvedValueOnce(null);
		await expect(
			service().start({
				subject: { kind: "service", serviceId: SERVICE },
				text: "x",
			}),
		).rejects.toThrow(/Service not found/);
		await expect(
			service().start({
				subject: { kind: "none" },
				text: "x",
				attachments: ["f1"],
			}),
		).rejects.toThrow(/draft/);
		harness.resolveSelection.mockResolvedValueOnce({
			runnable: false,
			reason: "No agent is installed",
			failure: "none-installed",
		});
		await expect(
			service().start({ subject: { kind: "none" }, text: "x" }),
		).rejects.toThrow(/No agent is installed/);
		harness.ensureReady.mockResolvedValueOnce({
			ready: false,
			reason: "Sign in first",
		});
		await expect(
			service().start({ subject: { kind: "none" }, text: "x" }),
		).rejects.toThrow(/Sign in first/);
		expect(investigations.startOrGet).not.toHaveBeenCalled();
	});

	it("claims the draft inside the run's create, so a lost race leaves no run and no job", async () => {
		attachments.claimDraft.mockRejectedValueOnce(new Error("not on this thread"));
		await expect(
			service().start({
				subject: { kind: "none" },
				text: "x",
				draftKey: DRAFT,
				attachments: ["f1"],
			}),
		).rejects.toThrow(/not on this thread/);
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
	});

	it("does not enter onCreate when threadRunOf rejects", async () => {
		const onCreate = vi.fn();
		investigations.startOrGet.mockImplementationOnce(
			async (dto: { onCreate?: (tx: unknown, id: string) => Promise<void> }) => {
				onCreate();
				await dto.onCreate?.(TX, RUN);
				return { investigation: { id: RUN }, created: true };
			},
		);
		dispatch.threadRunOf.mockRejectedValueOnce(new Error("disk gone"));
		await expect(
			service().start({ subject: { kind: "none" }, text: "x" }),
		).rejects.toThrow("disk gone");
		expect(onCreate).not.toHaveBeenCalled();
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
	});

	it("rejects with INTERNAL_SERVER_ERROR and skips postcommit when enqueue returns null or throws", async () => {
		dispatch.enqueueThreadJob.mockResolvedValueOnce(null);
		await expect(
			service().start({ subject: { kind: "none" }, text: "x" }),
		).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "The thread could not be queued. Try again.",
		});
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();

		dispatch.enqueueThreadJob.mockRejectedValueOnce(new Error("sqlite busy"));
		await expect(
			service().start({ subject: { kind: "none" }, text: "x" }),
		).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "The thread could not be queued. Try again.",
		});
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
	});

	it("tombstones the draft only once the job is stored, and keeps it when admission fails (#1024)", async () => {
		const consume = vi.fn(async () => "sent");
		const cite = vi.fn(async () => undefined);
		const withDrafts = (c: typeof consume) =>
			new ThreadsService(
				prisma as never,
				investigations as never,
				dispatch as never,
				harness as never,
				attachments as never,
				integrations as never,
				{ consume: c } as never,
				{ compose: async () => undefined, cite } as never,
				{} as never,
				{} as never,
			);
		const input = {
			subject: { kind: "none" as const },
			text: "x",
			draftScope: "new:home",
			draftRev: 3,
		};
		dispatch.enqueueThreadJob.mockResolvedValueOnce(null);
		await expect(withDrafts(consume).start(input)).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "The thread could not be queued. Try again.",
		});
		expect(consume).not.toHaveBeenCalled();
		expect(cite).not.toHaveBeenCalled();
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
		await withDrafts(consume).start(input);
		expect(consume).toHaveBeenCalledWith("new:home", 3);
		expect(dispatch.startAdmitted).toHaveBeenCalledWith(RUN);
	});

	it("post-commit failures in tombstone, cite, or relay (startAdmitted) do not fail the send (#1024)", async () => {
		const svc = new ThreadsService(
			prisma as never,
			investigations as never,
			dispatch as never,
			harness as never,
			attachments as never,
			integrations as never,
			{ consume: async () => { throw new Error("db locked"); } } as never,
			{ compose: async () => undefined, cite: async () => { throw new Error("cite failed"); } } as never,
			{} as never,
			{} as never,
		);
		dispatch.startAdmitted.mockRejectedValueOnce(new Error("relay down"));
		// Only this send's two warnings are taken; any other warning still reaches the real logger.
		const expected = [`Could not notify the dispatcher for thread ${RUN}`, `Could not cite references for thread ${RUN}`];
		const real = Logger.prototype.warn;
		const taken: unknown[] = [];
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(function (this: Logger, message, ...rest) {
			if (typeof message === "string" && expected.includes(message)) taken.push(message);
			else real.call(this, message, ...rest);
		});
		const out = await svc.start({
			subject: { kind: "none" },
			text: "x",
			draftScope: "new:home",
			draftRev: 1,
		});
		warn.mockRestore();
		expect(taken).toEqual(expected);
		expect(out).toMatchObject({ queued: true, jobId: "job-1" });
		expect(dispatch.startAdmitted).toHaveBeenCalledWith(RUN);
	});

	it("visit retries a lost race, then refuses with CONFLICT rather than report an unwritten visit", async () => {
		prisma.investigation.updateMany
			.mockResolvedValueOnce({ count: 0 })
			.mockResolvedValueOnce({ count: 1 });
		await expect(service().visit(RUN)).resolves.toHaveProperty("lastVisitedAt");
		expect(prisma.investigation.updateMany).toHaveBeenCalledTimes(2);

		prisma.investigation.updateMany.mockReset();
		prisma.investigation.updateMany.mockResolvedValue({ count: 0 });
		await expect(service().visit(RUN)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(prisma.investigation.updateMany).toHaveBeenCalledTimes(3);
	});

	it("lists a project's or a service's own threads, never its incidents' or schedules'", async () => {
		const rows = await service().list({ repositoryId: REPO, limit: 10 });
		expect(prisma.investigation.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { incidentId: null, scheduleId: null, repositoryId: REPO },
				take: 10,
			}),
		);
		expect(rows[0]).toMatchObject({
			id: RUN,
			subject: "project",
			kind: "chat",
			title: "Rename the retry helper",
		});
		await service().list({ serviceId: SERVICE, limit: 5 });
		expect(prisma.investigation.findMany).toHaveBeenLastCalledWith(
			expect.objectContaining({
				where: {
					incidentId: null,
					scheduleId: null,
					serviceId: SERVICE,
					repositoryId: null,
				},
			}),
		);
		await expect(service().list({ limit: 5 })).resolves.toEqual([]);
	});

	it("a run admitted after the preview refuses the settle until stopRunning is confirmed, and is stopped when it is", async () => {
		const updatedAt = new Date("2026-11-03T00:00:00Z");
		const updateMany = vi.fn(async () => ({ count: 1 }));
		Object.assign(prisma.investigation, {
			findUnique: vi.fn(async () => ({ id: "a", updatedAt, settledAt: null })),
			updateMany,
			findMany: vi.fn(async () => [
				{ id: "a", settledAt: null, lastActivityAt: null, updatedAt, teardownAt: null },
			]),
		});
		lifecycle.liveCount.mockResolvedValue(1);

		await expect(service().settle("a", true)).rejects.toMatchObject({
			code: "CONFLICT",
			message: "Settling stops 1 running run. Confirm to stop it.",
			data: { reason: "running", running: 1 },
		});
		expect(lifecycle.stopRunning).not.toHaveBeenCalled();
		expect(updateMany).not.toHaveBeenCalled();

		await service().settle("a", true, undefined, { stopRunning: true });
		expect(lifecycle.stopRunning).toHaveBeenCalledWith(["a"]);
	});

	it("settles every thread of an incident without moving their updatedAt", async () => {
		const updatedAt = new Date("2026-11-03T00:00:00Z");
		lifecycle.block.mockResolvedValue(["a", "b"]);
		const findUnique = vi.fn(async ({ where }: { where: { id: string } }) => ({
			id: where.id,
			updatedAt,
			settledAt: null,
		}));
		const updateMany = vi.fn(async () => ({ count: 1 }));
		Object.assign(prisma.investigation, {
			findUnique,
			updateMany,
			findMany: vi.fn(async () => [
				{ id: "a", settledAt: null, lastActivityAt: null, updatedAt, teardownAt: null },
				{ id: "b", settledAt: null, lastActivityAt: null, updatedAt, teardownAt: null },
			]),
		});

		const res = await service().settle("a", true);
		expect(res).toMatchObject({
			ids: ["a", "b"],
			previous: [
				{ id: "a", settledAt: null },
				{ id: "b", settledAt: null },
			],
			ended: {
				wakes: 0,
				watches: 0,
				crons: 0,
				children: 0,
				running: 0,
				worktrees: [],
			},
		});
		expect(typeof res.undoUntil).toBe("string");

		const settledCalls = updateMany.mock.calls.filter(
			(c: unknown[]) => "settledAt" in ((c[0] as { data?: object }).data ?? {}),
		);
		expect(settledCalls).toHaveLength(2);
		for (const [arg] of settledCalls as unknown as [
			{ where: object; data: { settledAt: Date; updatedAt: Date } },
		][]) {
			expect(arg.where).toMatchObject({ id: expect.any(String), updatedAt });
			expect(arg.data.updatedAt).toBe(updatedAt);
			expect(arg.data.settledAt).toBeInstanceOf(Date);
		}
		const teardowns = updateMany.mock.calls
			.map((c: unknown[]) => c[0] as { where: { id: string }; data: { teardownAt?: Date; updatedAt?: Date } })
			.filter((c: { data: object }) => "teardownAt" in c.data);
		expect(teardowns.map((c: { where: { id: string } }) => c.where.id)).toEqual(["a", "b"]);
		for (const c of teardowns) expect(c.data.updatedAt).toBe(updatedAt);
	});

	it("shows a row with an unknown level as none, and an investigation kind as such", () => {
		const view = threadView(
			row({
				accessLevel: "bogus",
				kind: "report",
				startedAt: new Date("2026-11-03T00:01:00Z"),
				completedAt: new Date("2026-11-03T00:02:00Z"),
				awaitingApprovalAt: new Date("2026-11-03T00:01:30Z"),
			}) as never,
		);
		expect(view.accessLevel).toBeNull();
		expect(view.kind).toBe("report");
		expect(view.completedAt).toBe("2026-11-03T00:02:00.000Z");
		expect(view.awaitingApprovalAt).toBe("2026-11-03T00:01:30.000Z");
	});
});

describe("ThreadsController (#1020)", () => {
	it("routes each call to the thread service or the attachment store", async () => {
		const threads = {
			start: vi.fn(async () => ({ investigationId: RUN })),
			list: vi.fn(async () => []),
		};
		const attachments = {
			uploadDraft: vi.fn(async () => ({ id: "a" })),
			uploadForRun: vi.fn(async () => ({ id: "b" })),
			readForRun: vi.fn(async () => new File(["x"], "x.txt")),
		};
		const routes = new ThreadsController(
			threads as never,
			attachments as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
		).routes();
		type Callable = {
			"~orpc": { handler: (o: { input: unknown; context?: unknown }) => unknown };
		};
		const call = (r: unknown, input: unknown) =>
			(r as Callable)["~orpc"].handler({
				input,
				context: {
					request: {
						operator: {
							device: { scopes: ["investigate:read", "investigate:operate"] },
						},
					},
				},
			});
		const file = new File(["x"], "x.txt");
		await call(routes.start, { subject: { kind: "none" }, text: "x" });
		expect(threads.start).toHaveBeenCalled();
		await expect(call(routes.list, { repositoryId: REPO, limit: 5 })).resolves.toEqual({
			data: [],
		});
		await call(routes.uploadDraftAttachment, { draftKey: DRAFT, file });
		expect(attachments.uploadDraft).toHaveBeenCalledWith(DRAFT, file);
		await call(routes.uploadAttachment, { id: RUN, file });
		expect(attachments.uploadForRun).toHaveBeenCalledWith(RUN, file);
		await call(routes.attachment, { id: RUN, attachmentId: "a" });
		expect(attachments.readForRun).toHaveBeenCalledWith(RUN, "a");
	});
});

describe("ThreadsService.settle (#1020)", () => {
	const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
	const stamp = new Date("2026-11-03T00:00:00Z");

	/** Two threads of one incident; B's guarded write always loses, like a row that keeps changing. */
	function build() {
		const settledAt = new Map<string, Date | null>([
			[A, null],
			[B, null],
		]);
		const other = new Map<string, string>();
		const lifecycle = {
			block: vi.fn(async (_id: string) => [A, B]),
			descendants: vi.fn(async () => []),
			preview: vi.fn(async () => ({
				wakes: 0,
				watches: 0,
				crons: 0,
				children: 0,
				running: 0,
				worktrees: [],
			})),
			stopRunning: vi.fn(async () => {}),
			endProcesses: vi.fn(async () => 0),
			liveCount: vi.fn(async () => 0),
		};
		const db = {
			investigation: {
				findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
					settledAt.has(where.id)
						? {
								id: where.id,
								incidentId: "inc",
								updatedAt: stamp,
								settledAt: settledAt.get(where.id),
							}
						: null,
				),
				findMany: vi.fn(async () =>
					[...settledAt].map(([id, at]) => ({
						id,
						settledAt: at,
						lastActivityAt: null,
						updatedAt: stamp,
						teardownAt: at ? new Date(stamp.getTime() + 10_000) : null,
					})),
				),
				updateMany: vi.fn(
					async ({
						where,
						data,
					}: {
						where: { id: string | { in: string[] } };
						data: { settledAt?: Date | null; teardownAt?: Date | null };
					}) => {
						if (typeof where.id === "string") {
							if (where.id === B) return { count: 0 };
							other.set("write", "kept");
							if ("settledAt" in data) settledAt.set(where.id, data.settledAt ?? null);
							return { count: 1 };
						}
						return { count: where.id?.in?.length ?? 0 };
					},
				),
			},
			threadWake: { updateMany: vi.fn(async () => ({ count: 0 })) },
			prWatch: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			$transaction: vi.fn(),
		};
		return {
			settledAt,
			other,
			db,
			lifecycle,
			svc: new ThreadsService(
				db as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{ consume: async () => "none", withDrafts: async () => new Set() } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
				{} as never,
				lifecycle as never,
			),
		};
	}

	it("writes the earlier threads back when a later one keeps conflicting, without a transaction", async () => {
		const { svc, settledAt, other, db } = build();
		await expect(svc.settle(A, true)).rejects.toMatchObject({ code: "CONFLICT" });
		expect(settledAt.get(A)).toBeNull();
		expect(other.get("write")).toBe("kept");
		expect(db.$transaction).not.toHaveBeenCalled();
	});

	it("leaves a thread another request settled since, when putting the earlier ones back", async () => {
		const { svc, settledAt, db } = build();
		const newer = new Date("2026-11-04T00:00:00Z");
		const real = db.investigation.updateMany.getMockImplementation() as (
			args: {
				where: { id: string | { in: string[] } };
				data: { settledAt?: Date | null; teardownAt?: Date | null };
			},
		) => Promise<{ count: number }>;
		db.investigation.updateMany.mockImplementation(async (args) => {
			if (args.where.id === B) settledAt.set(A, newer);
			return real(args);
		});
		await expect(svc.settle(A, true)).rejects.toMatchObject({ code: "CONFLICT" });
		expect(settledAt.get(A)).toEqual(newer);
	});

	it("writes back an undo that restores several threads when one conflicts", async () => {
		const { svc, settledAt } = build();
		settledAt.set(A, stamp);
		await expect(
			svc.settle(A, false, [
				{ id: A, settledAt: null },
				{ id: B, settledAt: null },
			]),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(settledAt.get(A)).toEqual(stamp);
	});

	it("a settle whose preview has running > 0 without stopRunning throws CONFLICT with running count", async () => {
		const { svc, lifecycle } = build();
		lifecycle.preview.mockResolvedValueOnce({
			wakes: 0,
			watches: 0,
			crons: 0,
			children: 0,
			running: 2,
			worktrees: [],
		});
		await expect(svc.settle(A, true)).rejects.toMatchObject({
			code: "CONFLICT",
			data: { reason: "running", running: 2 },
		});
	});

	it("a settle with something to end and operate: false throws FORBIDDEN", async () => {
		const { svc, lifecycle } = build();
		lifecycle.preview.mockResolvedValueOnce({
			wakes: 1,
			watches: 0,
			crons: 0,
			children: 0,
			running: 0,
			worktrees: [],
		});
		await expect(svc.settle(A, true, undefined, { operate: false })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
	});

	it("Undo after the named thread teardown ran throws CONFLICT Already ended", async () => {
		const { svc, db } = build();
		const past = new Date("2026-11-01T00:00:00Z");
		db.investigation.findMany.mockResolvedValueOnce([
			{
				id: A,
				settledAt: stamp,
				lastActivityAt: null,
				updatedAt: stamp,
				teardownAt: past,
			},
			{
				id: B,
				settledAt: null,
				lastActivityAt: null,
				updatedAt: stamp,
				teardownAt: null,
			},
		]);
		await expect(
			svc.settle(A, false, [
				{ id: A, settledAt: null },
				{ id: B, settledAt: null },
			]),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message: "Already ended",
		});
	});
});
