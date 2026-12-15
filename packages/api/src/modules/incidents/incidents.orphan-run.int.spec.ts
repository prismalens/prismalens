// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A run whose admission fails (integration lookup, or the job insert itself) leaves no live run,
 * job or "queued" timeline entry, keeps the draft and its file, and a retry queues once.
 */
import { randomUUID } from "node:crypto";
import { DraftBodySchema } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-orphan-run-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { prisma: raw } = await import("@prismalens/database");
const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { PrismaJobStore } = await import("../../infrastructure/dispatch/job-store.js");
const { DispatchService } = await import("../../infrastructure/dispatch/dispatch.service.js");
const { InvestigationsService } = await import("../investigations/investigations.service.js");
const { TimelineService } = await import("../timeline/timeline.service.js");
const { DraftsService } = await import("../composer/drafts.service.js");
const { IncidentsController } = await import("./incidents.controller.js");

const request = { operator: { device: { id: "dev", scopes: ["investigate:read", "investigate:operate"] } } };

type Handler = (a: { input: Record<string, unknown>; context: unknown }) => Promise<Record<string, unknown>>;

describe("a failed run admission leaves nothing behind", () => {
	let incidentId: string;
	let scope: string;
	let fileId: string;
	let handlers: Record<"chat" | "investigate", Handler>;
	const lookup = vi.fn();
	const relay = { attach: vi.fn() };

	const call = (name: "chat" | "investigate", extra: Record<string, unknown>, draftRev: number) =>
		handlers[name]({
			input: { id: incidentId, draftScope: scope, draftRev, attachments: [fileId], ...extra },
			context: { request },
		});

	const snapshot = async () => {
		const draft = await raw.composerDraft.findUniqueOrThrow({ where: { scope } });
		return {
			live: await raw.investigation.count({ where: { incidentId, status: { in: ["pending", "running"] } } }),
			jobs: await raw.job.findMany({ select: { payload: true } }),
			queued: await raw.timelineEntry.count({ where: { incidentId, type: "investigation_started" } }),
			files: await raw.attachment.count({ where: { id: fileId, incidentId } }),
			draft: { rev: draft.rev, generation: draft.generation, body: DraftBodySchema.parse(JSON.parse(draft.body)) },
		};
	};

	const failJobInsert = async (on: boolean) => {
		await raw.$executeRawUnsafe("DROP TRIGGER IF EXISTS orphan_jobs_fail");
		if (on)
			await raw.$executeRawUnsafe(
				"CREATE TRIGGER orphan_jobs_fail BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'job insert refused'); END",
			);
	};

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import("@prismalens/database/migrator");
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		const prisma = new PrismaService();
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
			dispatcher: { tick: vi.fn() },
			logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
		});
		const controller = new IncidentsController(
			{ findById: (id: string) => raw.incident.findUnique({ where: { id }, include: { service: true, alerts: true } }) } as never,
			investigations,
			dispatch,
			{ getIntegrationsForService: lookup } as never,
			{
				resolveSelection: async () => ({ runnable: true, harness: "claude-code", auto: true }),
				ensureReady: async () => ({ ready: true }),
			} as never,
			{
				forJob: async (_incident: string, ids: string[]) =>
					ids.map((id) => ({ id, name: "trace.txt", mimeType: "text/plain", size: 3, path: `/attachments/${id}` })),
			} as never,
			new DraftsService(prisma),
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);
		const procs = controller.incidents() as unknown as Record<string, { "~orpc": { handler: Handler } }>;
		handlers = { chat: procs.chat["~orpc"].handler, investigate: procs.investigate["~orpc"].handler };
	});

	afterAll(async () => {
		await raw.$disconnect();
		(await import("node:fs")).rmSync(env.root, { recursive: true, force: true });
	});

	beforeEach(async () => {
		await failJobInsert(false);
		for (const table of ["job", "timelineEntry", "investigation", "attachment", "composerDraft", "incident"] as const)
			await (raw[table] as { deleteMany(): Promise<unknown> }).deleteMany();
		incidentId = randomUUID();
		scope = `new:incident:${incidentId}`;
		fileId = randomUUID();
		lookup.mockReset().mockResolvedValue([]);
		relay.attach.mockClear();
	});

	const arrange = async (status: string) => {
		await raw.incident.create({
			data: { id: incidentId, number: 1, title: "Checkout down", severity: "high", status, priority: "p2" },
		});
		await raw.attachment.create({
			data: { id: fileId, incidentId, name: "trace.txt", mimeType: "text/plain", size: 3, sha256: "0".repeat(64) },
		});
		const body = DraftBodySchema.parse({
			text: "look at the db",
			draftKey: null,
			attachments: [fileId],
			quotes: [],
			references: [],
			choice: {},
		});
		await raw.composerDraft.create({ data: { scope, rev: 1, generation: 1, body: JSON.stringify(body) } });
	};

	const cases = [
		{ name: "chat", fn: "chat", status: "triggered", extra: { text: "look at the db" } },
		{ name: "investigate", fn: "investigate", status: "triggered", extra: {} },
		{ name: "recheck of a closed incident", fn: "investigate", status: "closed", extra: { brief: "Is it back?" } },
	] as const;
	const failures = [
		["the integration lookup rejects", async () => void lookup.mockRejectedValueOnce(new Error("integrations down"))],
		["the job insert is rejected", () => failJobInsert(true)],
	] as const;

	describe.each(cases)("$name", ({ fn, status, extra }) => {
		it.each(failures)("when %s: leaves no run, job or queued entry, keeps the draft and file, and a retry queues one job", async (_n, fail) => {
			await arrange(status);
			await fail();

			await expect(call(fn, extra, 1)).rejects.toThrow();
			const failed = await snapshot();
			expect({ live: failed.live, jobs: failed.jobs, queued: failed.queued, files: failed.files }).toEqual({
				live: 0,
				jobs: [],
				queued: 0,
				files: 1,
			});
			expect(failed.draft).toMatchObject({ rev: 1, generation: 1, body: { text: "look at the db", attachments: [fileId] } });
			expect(relay.attach).not.toHaveBeenCalled();

			await failJobInsert(false);
			await expect(call(fn, extra, 1)).resolves.toMatchObject({ incidentId, queued: true, jobId: expect.any(String) });
			const sent = await snapshot();
			expect({ live: sent.live, queued: sent.queued, files: sent.files }).toEqual({ live: 1, queued: 1, files: 1 });
			expect(sent.jobs).toHaveLength(1);
			const payload = JSON.parse(sent.jobs[0].payload);
			expect((fn === "chat" ? payload.chat : payload).attachments).toEqual([
				{ id: fileId, name: "trace.txt", mimeType: "text/plain", size: 3, path: `/attachments/${fileId}` },
			]);
			expect(sent.draft).toMatchObject({ rev: 2, generation: 2, body: { text: "", attachments: [] } });
			expect(relay.attach).toHaveBeenCalledTimes(1);
		});
	});
});
