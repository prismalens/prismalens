// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * OBJ-113: a run whose admission fails (integration lookup, or the job insert itself) leaves no
 * live run, job or "queued" timeline entry, keeps the draft and its files, and a retry queues once.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 10_000 });

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-orphan-run-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { PrismaJobStore } = await import("../../infrastructure/dispatch/job-store.js");
const { DispatchService } = await import("../../infrastructure/dispatch/dispatch.service.js");
const { InvestigationsService } = await import("../investigations/investigations.service.js");
const { TimelineService } = await import("../timeline/timeline.service.js");
const { DraftsService } = await import("../composer/drafts.service.js");
const { IncidentsController } = await import("./incidents.controller.js");

const SCOPE = "incident:orphan";
const request = { operator: { device: { id: "dev", scopes: ["investigate:read", "investigate:operate"] } } };

type Handler = (a: { input: Record<string, unknown>; context: unknown }) => Promise<Record<string, unknown>>;

describe("a failed run admission leaves nothing behind (OBJ-113)", () => {
	let prisma: InstanceType<typeof PrismaService>;
	let incidentId: string;
	let handlers: Record<"chat" | "investigate", Handler>;
	const lookup = vi.fn();
	const relay = { attach: vi.fn() };
	const dispatcher = { tick: vi.fn() };

	const call = (name: "chat" | "investigate", extra: Record<string, unknown>) =>
		handlers[name]({
			input: { id: incidentId, draftScope: SCOPE, draftRev: 1, ...extra },
			context: { request },
		});

	const snapshot = async () => ({
		live: await prisma.investigation.count({ where: { incidentId, status: { in: ["pending", "running"] } } }),
		jobs: await prisma.job.count(),
		timeline: await prisma.timelineEntry.count({ where: { incidentId, type: "investigation_started" } }),
		draft: await prisma.composerDraft.findUnique({ where: { scope: SCOPE } }),
		files: await prisma.attachment.count({ where: { draftKey: "dk" } }),
	});

	const failJobInsert = async (on: boolean) => {
		await prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS orphan_jobs_fail");
		if (on)
			await prisma.$executeRawUnsafe(
				"CREATE TRIGGER orphan_jobs_fail BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'job insert refused'); END",
			);
	};

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import("@prismalens/database/migrator");
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		prisma = new PrismaService();
		await prisma.$connect();

		const investigations = new InvestigationsService(
			prisma,
			new TimelineService(prisma),
			{} as never,
			{ isResetting: () => false, resetGeneration: () => 0, resetSince: () => false } as never,
			{} as never,
		);
		const dispatch = Object.assign(Object.create(DispatchService.prototype), {
			prisma,
			store: new PrismaJobStore(prisma.job),
			streamRelay: relay,
			dispatcher,
			logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
		});
		const incidents = {
			findById: (id: string) =>
				prisma.incident.findUnique({ where: { id }, include: { service: true, alerts: true } }),
		};
		const harness = {
			resolveSelection: async () => ({ runnable: true, harness: "claude-code", auto: true }),
			ensureReady: async () => ({ ready: true }),
		};
		const controller = new IncidentsController(
			incidents as never,
			investigations,
			dispatch,
			{ getIntegrationsForService: lookup } as never,
			harness as never,
			{ forJob: async () => [] } as never,
			new DraftsService(prisma),
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);
		const procs = controller.incidents() as unknown as Record<string, { "~orpc": { handler: Handler } }>;
		handlers = { chat: procs.chat["~orpc"].handler, investigate: procs.investigate["~orpc"].handler };
	});

	afterAll(async () => {
		await prisma?.$disconnect();
		(await import("node:fs")).rmSync(env.root, { recursive: true, force: true });
	});

	beforeEach(async () => {
		await failJobInsert(false);
		for (const table of ["job", "timelineEntry", "investigation", "attachment", "composerDraft", "incident"] as const)
			await (prisma[table] as { deleteMany(): Promise<unknown> }).deleteMany();
		incidentId = randomUUID();
		lookup.mockReset().mockResolvedValue([]);
		relay.attach.mockClear();
		dispatcher.tick.mockClear();
	});

	const arrange = async (status: string) => {
		await prisma.incident.create({
			data: { id: incidentId, number: 1, title: "Checkout down", severity: "high", status, priority: "p2" },
		});
		await prisma.composerDraft.create({
			data: {
				scope: SCOPE,
				rev: 1,
				generation: 1,
				body: JSON.stringify({ text: "look at the db", draftKey: "dk", attachments: [], quotes: [], references: [], choice: {} }),
			},
		});
		await prisma.attachment.create({
			data: { draftKey: "dk", name: "trace.txt", mimeType: "text/plain", size: 3, sha256: "0".repeat(64) },
		});
	};

	const cases = [
		{ name: "chat", fn: "chat", status: "triggered", extra: { text: "look at the db" } },
		{ name: "investigate", fn: "investigate", status: "triggered", extra: {} },
		{ name: "recheck with a brief", fn: "investigate", status: "resolved", extra: { brief: "Is it back?" } },
	] as const;
	const failures = [
		["the integration lookup rejects", async () => lookup.mockRejectedValueOnce(new Error("integrations down")), "integrations down"],
		["the job insert fails", () => failJobInsert(true), "job insert refused"],
	] as const;

	describe.each(cases)("$name", ({ fn, status, extra }) => {
		it.each(failures)("when %s: rejects, leaves no run, job or queued entry, keeps the draft, and a retry queues one job", async (_n, fail, message) => {
			await arrange(status);
			await fail();

			await expect(call(fn, extra)).rejects.toThrow(message);
			const failed = await snapshot();
			expect({ live: failed.live, jobs: failed.jobs, timeline: failed.timeline, files: failed.files }).toEqual({
				live: 0, jobs: 0, timeline: 0, files: 1,
			});
			expect(failed.draft).toMatchObject({ rev: 1, generation: 1 });
			expect(JSON.parse(failed.draft!.body)).toMatchObject({ text: "look at the db", draftKey: "dk" });
			expect(relay.attach).not.toHaveBeenCalled();

			await failJobInsert(false);
			const retried = await call(fn, extra);
			expect(retried).toMatchObject({ incidentId, queued: true, jobId: expect.any(String) });
			const sent = await snapshot();
			expect({ live: sent.live, jobs: sent.jobs, timeline: sent.timeline, files: sent.files }).toEqual({
				live: 1, jobs: 1, timeline: 1, files: 0,
			});
			expect(sent.draft).toMatchObject({ rev: 2, generation: 2 });
			expect(relay.attach).toHaveBeenCalledTimes(1);

			// A duplicate of the committed send adds no second job.
			await call(fn, { ...extra, draftRev: 2 }).catch(() => undefined);
			expect((await snapshot()).jobs).toBe(1);
		});
	});
});
