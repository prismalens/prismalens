// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadJobData } from "@prismalens/wire";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { RunPorts } from "./run-ports.js";
import { fromPerson, fromSystem } from "./message-origin.js";
import type { JobRunner } from "./dispatcher.js";
import { startService, stopService } from "../../../test/support/running.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 1162 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-dispatch-spec-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root, ports: null as RunPorts | null, runner: null as JobRunner | null };
});

vi.mock("./in-process-runner.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./in-process-runner.js")>();
	return {
		...actual,
		createInProcessRunner: (ports: RunPorts) => {
			env.ports = ports;
			const real = actual.createInProcessRunner(ports);
			return ((job, sink) => (env.runner ?? real)(job, sink)) satisfies JobRunner;
		},
	};
});

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { ThreadRunsService } = await import(
	"../runs/thread-runs.service.js"
);
const {
	CheckoutGone,
	DispatchService,
	FollowUpRefused,
	isCustomModel,
	resolveHarnessRunModel,
} = await import("./dispatch.service.js");
const receipts = await import("./harness-receipt.js");
const { runDirFor } = await import("./thread-run.js");
const { PrismaJobStore, SCHEDULED_KIND } = await import("./job-store.js");
const { createPrismaThreadStore } = await import(
	"./prisma-thread-store.js"
);
const { agentSessionsOf } = await import(
	"../runs/follow-up-route.js"
);

type Row = Record<string, unknown>;

/** A minimal in-memory Prisma `job` delegate, for the tests that never reach the database. */
class FakeJobDelegate {
	rows: Row[];
	constructor(rows: Row[]) {
		this.rows = rows;
	}
	async create() {
		throw new Error("not used");
	}
	async findMany(): Promise<Row[]> {
		return [];
	}
	async findUnique(): Promise<Row | null> {
		return null;
	}
	async updateMany(): Promise<{ count: number }> {
		return { count: 0 };
	}
}

function fakePrisma(rows: Row[]) {
	return { job: new FakeJobDelegate(rows) } as unknown as import("../../store/prisma/prisma.service.js").PrismaService;
}

function fakeBus() {
	return { publish: vi.fn(() => 0), subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })) };
}

const RESTART_REASON = "API restarted while the run was in flight";
const restoreDone = { status: "completed" as const, completedAt: "2026-09-30T10:00:00.000Z", error: null };

let prisma: InstanceType<typeof PrismaService>;
let threadRuns: InstanceType<typeof ThreadRunsService>;
let legacyNo = 0;
/** One pending job of each payload form, never claimed, so no liveTurn yet (T14); kept across tests. */
const legacy: Record<"initial" | "chat" | "ask" | "continue", string> = {
	initial: "",
	chat: "",
	ask: "",
	continue: "",
};

beforeAll(async () => {
	const { getConfig } = await import("../../host/config/index.js");
	if (!getConfig().PRISMALENS_DB_URL.includes(env.root))
		throw new Error(`refusing to run: the config was read first (${getConfig().PRISMALENS_DB_URL})`);
	const { runMigrations } = await import("../../store/migrator/index.js");
	await runMigrations({ log: () => {} });
	const { prisma: raw } = await import("../../store/index.js");
	const seed = async (form: keyof typeof legacy, payload: (id: string) => Row) => {
		legacyNo++;
		const id = `10000000-0000-4000-8000-0000000000${String(legacyNo).padStart(2, "0")}`;
		await raw.$executeRawUnsafe(
			`INSERT INTO "threads" ("id","status","harness","acpSessionId","workspace","updatedAt") VALUES (?,?,?,?,?,?)`,
			id,
			"pending",
			"opencode",
			"ses_legacy",
			JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }),
			Date.now(),
		);
		await raw.$executeRawUnsafe(
			`INSERT INTO "jobs" ("id","threadId","payload","status","updatedAt") VALUES (?,?,?,?,?)`,
			`job-legacy-${form}`,
			id,
			JSON.stringify({ threadId: id, ...payload(id) }),
			"pending",
			Date.now(),
		);
		legacy[form] = id;
	};
	const ask = { text: "why?", mode: "queue", restore: restoreDone };
	await seed("initial", () => ({}));
	await seed("chat", () => ({ chat: { text: "what fired?" } }));
	await seed("ask", () => ({ resume: ask }));
	await seed("continue", () => ({
		resume: { ...ask, kind: "continue", restore: { status: "cancelled", completedAt: null, error: null } },
	}));
	prisma = new PrismaService();
	threadRuns = new ThreadRunsService(
		prisma,
		{ isResetting: () => false, resetGeneration: () => 0, resetSince: () => false } as never,
	);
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
	const keep = Object.values(legacy);
	await prisma.threadWait.deleteMany();
	await prisma.threadMessage.deleteMany();
	await prisma.job.deleteMany({ where: { threadId: { notIn: keep } } });
	await prisma.thread.deleteMany({ where: { id: { notIn: keep } } });
});

function realDispatch(
	resolveSelection: (asked: { harness?: string }) => Promise<unknown> = async (asked) => ({ runnable: true, harness: asked.harness ?? "opencode", auto: false }),
	checkedOutcome: () => string | null = () => null,
) {
	const telemetry = {
		isEnabled: vi.fn(async () => true),
		capture: vi.fn(async () => {}),
		captureFinished: vi.fn(async () => {}),
	};
	const attach = vi.fn();
	const service = new DispatchService(
		fakeBus() as never,
		{ attach } as never,
		threadRuns,
		{
			resolveSelection,
			checkedOutcome,
			getSettings: vi.fn(async () => ({})),
			effectiveChoice: vi.fn(async () => ({ accessLevel: "supervised" })),
			resolveInstance: vi.fn(async () => ({})),
			resumeAfterRestart: vi.fn(async () => true),
			levelOn: vi.fn(async (_id: string, held: string) => held),
		} as never,
		{} as never,
		prisma,
		{} as never,
		telemetry as never,
	);
	vi.spyOn(service["dispatcher"], "tick").mockResolvedValue(undefined);
	vi.spyOn(service["dispatcher"], "start").mockImplementation(() => {});
	return { service, telemetry, attach, ports: env.ports as RunPorts };
}

async function thread(data: Row = {}, at = Date.now()) {
	return prisma.thread.create({
		data: {
			status: "completed",
			harness: "opencode",
			acpSessionId: "ses_1",
			workspace: JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }),
			createdAt: new Date(at),
			...data,
		},
	});
}

async function job(threadId: string, payload: Partial<ThreadJobData>, status: string) {
	return prisma.job.create({
		data: {
			threadId,
			payload: JSON.stringify({ threadId: threadId, ...payload }),
			status,
		},
	});
}

const read = (id: string) => prisma.thread.findUniqueOrThrow({ where: { id } });

describe("resolveHarnessRunModel (#634, #639)", () => {
	it("resolves a model and its source for a harness that can take one", () => {
		expect(resolveHarnessRunModel("opencode", "synthetic/model-a")).toEqual({
			model: "synthetic/model-a",
			modelSource: "operator",
		});
	});

	it("claims no model and no source for a modelVia: unsupported harness", () => {
		expect(resolveHarnessRunModel("copilot", undefined)).toEqual({});
	});
});

describe("isCustomModel truth table (#673 w57)", () => {
	it("claude-code custom operator -> true", () => {
		expect(
			isCustomModel(
				{ model: "gw-1", modelSource: "operator" },
				["gw-1"],
			),
		).toBe(true);
	});

	it("same id not in list -> false", () => {
		expect(
			isCustomModel(
				{ model: "gw-1", modelSource: "operator" },
				["other-model"],
			),
		).toBe(false);
	});

	it("modelSource 'env' -> false", () => {
		expect(
			isCustomModel(
				{ model: "gw-1", modelSource: "env" },
				["gw-1"],
			),
		).toBe(false);
	});

	it("codex with the id in its list is now true", () => {
		expect(
			isCustomModel(
				{ model: "gw-1", modelSource: "operator" },
				["gw-1"],
			),
		).toBe(true);
	});
});

describe("DispatchService.resolveHarness: the run's chips over Settings (#673 w52)", () => {
	function withSettings(settings: Row, runModel: string | null = null) {
		const harnessService = {
			runModelOverride: vi.fn((_id: string, _instance?: string | null) => runModel),
			resolveSelection: vi.fn(async (asked: { harness?: string }) => ({
				runnable: true,
				harness: asked.harness ?? settings.harness,
				auto: false,
			})),
			getSettings: vi.fn(async () => settings),
			localDefaultOf: vi.fn(() => ({ permission: null })),
			runtimeFor: vi.fn(async () => ({ env: {}, note: null })),
		};
		const service = new DispatchService(
			// biome-ignore lint/suspicious/noExplicitAny: constructing directly with fakes.
			fakeBus() as any,
			{ attach: vi.fn() } as any,
			{} as any,
			harnessService as any,
			{} as any,
			fakePrisma([]),
			{} as any,
			{} as any,
		);
		return { service, harnessService };
	}
	const settings = {
		harness: "opencode",
		models: { opencode: "vendor/stored", codex: "gpt-stored" },
		efforts: { opencode: "low", codex: "medium" },
		accessLevels: { codex: "auto" },
	};

	it("starts a run with no starred model on the agent's run-model override (HarnessService picks a signed-in one)", async () => {
		const { service } = withSettings(
			{ harness: "opencode", models: {} },
			"ollama-cloud/qwen",
		);
		await expect(service.resolveHarness()).resolves.toMatchObject({
			model: "ollama-cloud/qwen",
		});
	});

	it("takes the run-model override of the instance the run names", async () => {
		const { service, harnessService } = withSettings({ harness: "opencode", models: {} });
		harnessService.runModelOverride.mockImplementation((_id, instance) =>
			instance === "work" ? "vendor/work" : "vendor/external",
		);
		await expect(
			service.resolveHarness({ harness: "opencode", agentInstance: "work" }),
		).resolves.toMatchObject({ model: "vendor/work" });
		expect(harnessService.runModelOverride).toHaveBeenCalledWith("opencode", "work");
	});

	it("keeps the saved model on a named instance, over its run-model override", async () => {
		const { service } = withSettings(settings, "vendor/override");
		await expect(
			service.resolveHarness({ harness: "opencode", agentInstance: "work" }),
		).resolves.toMatchObject({ model: "vendor/stored", modelSource: "operator" });
	});

	it("reads Settings when the run names nothing (a scheduled run)", async () => {
		const { service, harnessService } = withSettings(settings);
		await expect(service.resolveHarness()).resolves.toMatchObject({
			selection: { harness: "opencode" },
			model: "vendor/stored",
			modelSource: "operator",
			effort: "low",
		});
		expect(harnessService.resolveSelection).toHaveBeenCalledWith({});
	});

	it("prefers each field the run named, and falls back per field for the rest", async () => {
		const { service, harnessService } = withSettings(settings);
		await expect(
			service.resolveHarness({ harness: "codex", effort: "high" }),
		).resolves.toMatchObject({
			selection: { harness: "codex" },
			model: "gpt-stored",
			effort: "high",
			accessLevel: "auto",
		});
		expect(harnessService.resolveSelection).toHaveBeenCalledWith({
			harness: "codex",
			effort: "high",
		});
		await expect(
			service.resolveHarness({ model: "vendor/asked" }),
		).resolves.toMatchObject({ model: "vendor/asked", effort: "low" });
	});

	it("takes null as the agent's own default, not Settings'", async () => {
		const { service } = withSettings(settings);
		const r = await service.resolveHarness({ model: null, effort: null });
		expect(r.model).toBeUndefined();
		expect(r.effort).toBeUndefined();
	});

	it("returns customModel true for custom operator model in customModels list (#673 w57)", async () => {
		const { service } = withSettings({
			models: { "claude-code": "gw-1" },
			customModels: { "claude-code": ["gw-1"] },
		});
		await expect(
			service.resolveHarness({ harness: "claude-code" }),
		).resolves.toMatchObject({
			model: "gw-1",
			modelSource: "operator",
			customModel: true,
		});
	});
});

describe("DispatchService.resumeThread (#747, #673 w59)", () => {
	it("reopens a finished run as pending with an answer turn, and rearms its job with what to put back", async () => {
		const { service, attach } = realDispatch();
		const done = await thread({ completedAt: new Date(restoreDone.completedAt) });
		await job(done.id, {}, "succeeded");

		expect(await service.resumeThread(done.id, fromPerson("why the pool?"), "queue")).toBe(true);

		expect(await read(done.id)).toMatchObject({ status: "pending", completedAt: null, liveTurn: "answer" });
		const rearmed = await prisma.job.findUniqueOrThrow({ where: { threadId: done.id } });
		expect(rearmed.status).toBe("pending");
		expect(JSON.parse(rearmed.payload).resume).toEqual({
			text: "why the pool?",
			origin: { kind: "person" },
			mode: "queue",
			restore: restoreDone,
			to: { harness: "opencode" },
		});
		expect(attach).toHaveBeenCalledWith(done.id);
	});

	it("resumeThread: live check, CAS, liveTurn and job rearm are one transaction; a failing rearm leaves the row and liveTurn untouched (T11)", async () => {
		const { service } = realDispatch();
		const done = await thread({ completedAt: new Date(restoreDone.completedAt) });
		await job(done.id, {}, "succeeded");
		const rearm = vi
			.spyOn(PrismaJobStore.prototype, "enqueue")
			.mockRejectedValueOnce(new Error("disk full"));

		await expect(service.resumeThread(done.id, fromPerson("why?"), "queue")).rejects.toThrow("disk full");

		rearm.mockRestore();
		expect(await read(done.id)).toMatchObject({
			status: "completed",
			completedAt: new Date(restoreDone.completedAt),
			liveTurn: null,
		});
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: done.id } })).status).toBe("succeeded");
	});

	it("keeps the level the run asked for, and none on a row from before levels (#673 w21)", async () => {
		const { service } = realDispatch();
		const ran = await thread({ agentMode: "acceptEdits", accessLevel: "auto-edits" });
		await service.resumeThread(ran.id, fromPerson("and now?"), "queue");
		const kept = await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } });
		expect(JSON.parse(kept.payload)).toMatchObject({ accessLevel: "auto-edits" });

		const old = await thread({ agentMode: "acceptEdits" });
		await job(old.id, { access: "workspace-write" } as never, "succeeded");
		await service.resumeThread(old.id, fromPerson("and now?"), "queue");
		const dropped = await prisma.job.findUniqueOrThrow({ where: { threadId: old.id } });
		expect(JSON.parse(dropped.payload)).not.toHaveProperty("accessLevel");
		expect(JSON.parse(dropped.payload)).not.toHaveProperty("agentMode");
	});

	it("a follow-up on a scheduled run keeps the run's own level, as on a person's", async () => {
		const { service } = realDispatch();
		const ran = await thread({ triggerType: "scheduled", accessLevel: "auto", agentMode: "build" });
		await service.resumeThread(ran.id, fromPerson("and now?"), "queue");
		const rearmed = await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } });
		expect(JSON.parse(rearmed.payload)).toMatchObject({ accessLevel: "auto" });
	});

	it("keeps a scheduled run marked as one on follow-up; a person's stays a person's (#1020 R41)", async () => {
		const { service } = realDispatch();
		const ran = await thread({ triggerType: "scheduled", accessLevel: "auto", agentMode: "build" });
		await service.resumeThread(ran.id, fromPerson("and now?"), "queue");
		const rearmed = await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } });
		expect(JSON.parse(rearmed.payload)).toMatchObject({ startedBy: "schedule" });

		const mine = await thread({ triggerType: "manual", accessLevel: "auto" });
		await service.resumeThread(mine.id, fromPerson("and now?"), "queue");
		const own = await prisma.job.findUniqueOrThrow({ where: { threadId: mine.id } });
		expect(JSON.parse(own.payload)).toMatchObject({ startedBy: "person" });
	});

	it("a follow-up that names a level stores it on the run and sends it with the job (COMP1)", async () => {
		const { service } = realDispatch();
		const ran = await thread({ accessLevel: "auto-edits" });
		const to = { accessLevel: "full-access" } as never;
		expect(await service.resumeThread(ran.id, fromPerson("and now?"), "queue", [], to)).toBe(true);
		const rearmed = await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } });
		expect({ row: (await read(ran.id)).accessLevel, job: JSON.parse(rearmed.payload).accessLevel }).toEqual({
			row: "full-access",
			job: "full-access",
		});
	});

	it("a level named on a scheduled run's follow-up is stored and sent (COMP1)", async () => {
		const { service } = realDispatch();
		const ran = await thread({ triggerType: "scheduled", accessLevel: "auto" });
		const to = { accessLevel: "full-access" } as never;
		expect(await service.resumeThread(ran.id, fromPerson("and now?"), "queue", [], to)).toBe(true);
		const rearmed = await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } });
		expect({ row: (await read(ran.id)).accessLevel, job: JSON.parse(rearmed.payload).accessLevel }).toEqual({
			row: "full-access",
			job: "full-access",
		});
	});

	it.each(["scheduled", "manual"])("a wake and a person's message both queue a %s thread's stored level", async (triggerType) => {
		const { service } = realDispatch();
		const queued = async (id: string) =>
			JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: id } })).payload).accessLevel;
		const woken = await thread({ triggerType, accessLevel: "auto-edits" });
		const due = await prisma.threadWake.create({
			data: { threadId: woken.id, kind: "limit", at: new Date(), reason: "limit reset" },
		});
		const asked = await thread({ triggerType, accessLevel: "auto-edits" });

		expect(await service.resumeThread(woken.id, fromPerson("carry on"), "queue", [], {}, undefined, { wakeId: due.id })).toBe(true);
		expect(await service.resumeThread(asked.id, fromPerson("and now?"), "queue")).toBe(true);

		expect([await queued(woken.id), await queued(asked.id)]).toEqual(["auto-edits", "auto-edits"]);
	});

	// The earlier resolve is stubbed to pass, so only the admission's own transaction can see the login is gone.
	it.each([
		{ login: "the login the follow-up names", row: null, to: { harness: "opencode" as const, agentInstance: "cgone00000000000000000001" } },
		{ login: "the thread's own login, the follow-up naming none", row: "cgone00000000000000000001", to: {} },
	])("refuses when $login was removed, and leaves the thread and its job as they were", async ({ row, to }) => {
		const { service } = realDispatch();
		const done = await thread({ agentInstance: row });
		await job(done.id, {}, "succeeded");
		const jobBefore = await prisma.job.findUniqueOrThrow({ where: { threadId: done.id } });

		const outcome = await service
			.resumeThread(done.id, fromPerson("why?"), "queue", [], to)
			.catch((e: unknown) => e);

		expect({ type: (outcome as Error).constructor, message: (outcome as Error).message }).toEqual({
			type: FollowUpRefused,
			message: "Agent instance cgone00000000000000000001 does not exist. Choose another agent in Settings → Agents.",
		});
		expect(await read(done.id)).toMatchObject({ status: "completed", liveTurn: null });
		expect(await prisma.job.findUniqueOrThrow({ where: { threadId: done.id } })).toEqual(jobBefore);
	});

	describe("a follow-up in another agent, or after a restart (never a dead end)", () => {
		it("hands off to a fresh session of the agent the chips name, at the run's own level", async () => {
			const { service } = realDispatch();
			const ran = await thread({ accessLevel: "auto-edits" });
			await service.resumeThread(ran.id, fromPerson("second opinion?"), "queue", [], { harness: "codex", model: "gpt-x" });
			const payload = JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } })).payload);
			expect(payload.accessLevel).toBe("auto-edits");
			expect(payload.resume).toMatchObject({ handoff: true, to: { harness: "codex", model: "gpt-x" } });
		});

		it("loads the run's own session when the chips keep its agent", async () => {
			const { service } = realDispatch();
			const ran = await thread();
			await service.resumeThread(ran.id, fromPerson("and?"), "queue", [], { effort: "high" });
			const payload = JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: ran.id } })).payload);
			expect(payload.resume).not.toHaveProperty("handoff");
			expect(payload.resume.to).toEqual({ harness: "opencode", effort: "high" });
		});

		it("tells the agent a restart may have cut its last command short", async () => {
			const { service } = realDispatch();
			const cut = await thread({ status: "failed", endReason: "interrupted", acpSessionId: null });
			await service.resumeThread(cut.id, fromPerson("carry on"), "queue");
			const payload = JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: cut.id } })).payload);
			expect(payload.resume).toMatchObject({ handoff: true, afterRestart: true });
		});

		it("handoff-L9: omits afterRestart on follow-up when an earlier follow-up already ran", async () => {
			const { service } = realDispatch();
			const cut = await thread({ status: "failed", endReason: "interrupted", acpSessionId: null });
			await prisma.threadEvent.create({
				data: {
					threadId: cut.id,
					seq: 1,
					branchId: "run",
					event: JSON.stringify({ kind: "operator_message", resumed: [], text: "earlier", mode: "queue", delivered: true }),
				},
			});
			await service.resumeThread(cut.id, fromPerson("carry on"), "queue");
			const payload = JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: cut.id } })).payload);
			expect(payload.resume).not.toHaveProperty("afterRestart");
		});

		it("handoff-L9: afterRestart resolves false for non-interrupted and true for interrupted without follow-up events", async () => {
			const { service } = realDispatch();
			const run = await thread();
			expect(await service.afterRestart(run.id, "limited")).toBe(false);
			expect(await service.afterRestart(run.id, "interrupted")).toBe(true);
		});

		it("refuses a recipient the preflight fails, with the problem and the fix, and leaves the row alone", async () => {
			const { service } = realDispatch(
				vi.fn(async () => ({ runnable: false, failure: "pinned-harness-missing", reason: "Codex is not on this machine. Install: npm i -g @openai/codex", harness: "codex" })),
			);
			const ran = await thread();
			await expect(
				service.resumeThread(ran.id, fromPerson("and?"), "queue", [], { harness: "codex" }),
			).rejects.toThrow("Codex is not on this machine. Install: npm i -g @openai/codex Install it (");
			expect(await read(ran.id)).toMatchObject({ status: "completed" });
		});

		it("refuses an agent whose last check asked for a sign-in", async () => {
			const { service } = realDispatch(undefined, vi.fn(() => "sign-in-needed"));
			const ran = await thread();
			await expect(
				service.resumeThread(ran.id, fromPerson("and?"), "queue", [], { harness: "claude-code" }),
			).rejects.toThrow("Claude Code is not signed in. Sign in:");
		});
	});

	it("admits one of two follow-ups sent together", async () => {
		const { service } = realDispatch();
		const failed = await thread({ status: "failed", error: "boom" });

		const results = await Promise.all([
			service.resumeThread(failed.id, fromPerson("a"), "queue"),
			service.resumeThread(failed.id, fromPerson("b"), "queue"),
		]);

		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await prisma.job.count({ where: { threadId: failed.id } })).toBe(1);
	});

	it("with session.claims naming two queued thread messages to the thread, admission returns true, both rows read delivered, and a threadWait from the thread to the sender of a result claim is deleted", async () => {
		const { service } = realDispatch();
		const done = await thread({ completedAt: new Date(restoreDone.completedAt) });
		const sender = await thread({ completedAt: new Date(restoreDone.completedAt) });

		await prisma.threadMessage.create({
			data: {
				id: "claim-msg-1",
				rootId: done.id,
				fromId: sender.id,
				toId: done.id,
				type: "result",
				text: "result payload",
				requestId: "req-1",
				state: "queued",
			},
		});
		await prisma.threadMessage.create({
			data: {
				id: "claim-msg-2",
				rootId: done.id,
				fromId: sender.id,
				toId: done.id,
				type: "handoff",
				text: "handoff payload",
				requestId: "req-2",
				state: "queued",
			},
		});
		await prisma.threadWait.create({
			data: {
				waiterId: done.id,
				targetId: sender.id,
				mode: "any",
			},
		});

		const admitted = await service.resumeThread(
			done.id,
			fromPerson("resuming with claims"),
			"queue",
			[],
			{},
			undefined,
			{ claims: ["claim-msg-1", "claim-msg-2"] },
		);

		expect(admitted).toBe(true);
		const m1 = await prisma.threadMessage.findUniqueOrThrow({ where: { id: "claim-msg-1" } });
		const m2 = await prisma.threadMessage.findUniqueOrThrow({ where: { id: "claim-msg-2" } });
		expect(m1.state).toBe("delivered");
		expect(m1.deliveredAt).not.toBeNull();
		expect(m2.state).toBe("delivered");
		expect(m2.deliveredAt).not.toBeNull();

		const waitCount = await prisma.threadWait.count({
			where: { waiterId: done.id, targetId: sender.id },
		});
		expect(waitCount).toBe(0);
	});

	it("when one claimed row is already delivered, admission returns false, the thread's status is unchanged, no job is enqueued, and the other row is still queued", async () => {
		const { service } = realDispatch();
		const done = await thread({ status: "completed", completedAt: new Date(restoreDone.completedAt) });
		const sender = await thread({ completedAt: new Date(restoreDone.completedAt) });

		await prisma.threadMessage.create({
			data: {
				id: "claim-already-delivered",
				rootId: done.id,
				fromId: sender.id,
				toId: done.id,
				type: "result",
				text: "already delivered",
				requestId: "req-delivered",
				state: "delivered",
				deliveredAt: new Date(),
			},
		});
		await prisma.threadMessage.create({
			data: {
				id: "claim-still-queued",
				rootId: done.id,
				fromId: sender.id,
				toId: done.id,
				type: "handoff",
				text: "still queued",
				requestId: "req-queued",
				state: "queued",
			},
		});

		const admitted = await service.resumeThread(
			done.id,
			fromPerson("resuming with stale claim"),
			"queue",
			[],
			{},
			undefined,
			{ claims: ["claim-already-delivered", "claim-still-queued"] },
		);

		expect(admitted).toBe(false);
		expect((await read(done.id)).status).toBe("completed");
		expect(await prisma.job.count({ where: { threadId: done.id } })).toBe(0);
		const stillQueued = await prisma.threadMessage.findUniqueOrThrow({ where: { id: "claim-still-queued" } });
		expect(stillQueued.state).toBe("queued");
		expect(stillQueued.deliveredAt).toBeNull();
	});

	it("refuses a follow-up in a plain folder while another thread works in it or a folder inside it (#1020)", async () => {
		const { service } = realDispatch();
		const stamp = Date.now();
		const outer = await prisma.repository.create({
			data: { sourceKind: "folder", fullName: `notes-${stamp}`, url: `/plain-${stamp}/notes`, plain: true },
		});
		const inner = await prisma.repository.create({
			data: { sourceKind: "folder", fullName: `sub-${stamp}`, url: `/plain-${stamp}/notes/sub`, plain: true },
		});
		const done = await prisma.thread.create({
			data: {
				repositoryId: outer.id,
				status: "completed",
				harness: "opencode",
				acpSessionId: "ses_1",
				workspace: JSON.stringify({ layout: "folder", cwd: outer.url, repos: [] }),
			},
		});
		await prisma.thread.create({
			data: { repositoryId: inner.id, status: "running" },
		});

		await expect(service.resumeThread(done.id, fromPerson("tidy up"), "queue")).rejects.toThrow(
			"A thread is already working in this folder.",
		);
		expect((await read(done.id)).status).toBe("completed");
	});
});

describe("a stale Stop never relabels a finished run (#804 OBJ-025)", () => {
	it("Cancel read the run live, the result landed, then Cancel's fallback ran: completed stands, no Stop lingers", async () => {
		const completedAt = new Date("2026-10-08T17:02:00.000Z");
		const row = await thread({ status: "running", liveTurn: "answer" });
		// The run finishes between Cancel's live read and its writes.
		await prisma.thread.update({
			where: { id: row.id },
			data: { status: "completed", summary: "s", completedAt, liveTurn: null },
		});
	
		// What the controller's fallback does next, with no receiver for the publish.
		await threadRuns.markStopRequested(row.id);
		const cancelled = await threadRuns.cancelPending(row.id);

		expect(cancelled).toBeNull();
		expect(await read(row.id)).toMatchObject({ status: "completed", completedAt, stopRequestedAt: null });
	});

	it("Stop on an unclaimed Ask whose event read throws once: completed standing, original time and error, stopped, live columns cleared (#804 OBJ-031)", async () => {
		const { service } = realDispatch();
		const completedAt = new Date(restoreDone.completedAt);
		const row = await thread({ status: "pending", liveTurn: "answer", summary: "s" });
		await job(row.id, { resume: { text: "why?", mode: "queue", restore: restoreDone } }, "cancelled");
		const seq = vi.spyOn(threadRuns, "lastEventSeq").mockRejectedValueOnce(new Error("SQLITE_BUSY"));

		expect(await service.restoreFollowUp(row.id, "Stopped before the follow-up started.", "stopped")).toBe(true);

		seq.mockRestore();
		expect(await read(row.id)).toMatchObject({
			status: "completed",
			completedAt,
			error: null,
			lastTurnOutcome: "stopped",
			liveTurn: null,
			stopRequestedAt: null,
		});
	});

	it("a pending follow-up that ended meanwhile is not put back, and nothing is said in the conversation", async () => {
		const { service } = realDispatch();
		const completedAt = new Date("2026-10-08T17:40:00.000Z");
		const row = await thread({ status: "completed", completedAt, lastTurnOutcome: "answered" });
		await job(row.id, { resume: { text: "why?", mode: "queue", restore: restoreDone } }, "cancelled");

		await service.restoreFollowUp(row.id, "Stopped before the follow-up started.", "stopped");

		expect(await read(row.id)).toMatchObject({ status: "completed", completedAt, lastTurnOutcome: "answered" });
		expect(await prisma.threadEvent.count({ where: { threadId: row.id } })).toBe(0);
	});
});

describe("dispatch run telemetry", () => {
	it("captures run_started once with the run's harness and trigger when it starts", async () => {
		const { ports, telemetry } = realDispatch();
		const row = await thread({ status: "pending", harness: "opencode", triggerType: "manual" });

		expect(await ports.updateStatus(row.id, { status: "running" })).toBe(true);
		expect(telemetry.capture).toHaveBeenCalledTimes(1);
		expect(telemetry.capture).toHaveBeenCalledWith("run_started", { harness: "opencode", trigger: "manual" });
	});
});

describe("ports: refused and applied writes (T5, OBJ-010 a)", () => {
	it("a failed status write after Stop: false back, no telemetry, the row stays live", async () => {
		const { ports, telemetry } = realDispatch();
		const row = await thread({ status: "running", liveTurn: "answer", stopRequestedAt: new Date() });

		expect(await ports.updateStatus(row.id, { status: "failed", error: "boom" })).toBe(false);

		expect(telemetry.captureFinished).not.toHaveBeenCalled();
		expect(await read(row.id)).toMatchObject({ status: "running", liveTurn: "answer" });
	});

	it("a result write after Stop: false back", async () => {
		const { ports } = realDispatch();
		const row = await thread({ status: "running", liveTurn: "answer", stopRequestedAt: new Date() });

		const applied = await ports.writeResult(row.id, {
			status: "completed",
			summary: "pool exhausted",
		});

		expect(applied).toBe(false);
		expect((await read(row.id)).summary).toBeNull();
	});

	it("a result write on an ended row: false back, the row untouched", async () => {
		const { ports } = realDispatch();
		const row = await thread({ status: "failed", error: "boom" });

		const applied = await ports.writeResult(row.id, { status: "completed", summary: "late" });

		expect(applied).toBe(false);
		expect(await read(row.id)).toMatchObject({ status: "failed", error: "boom" });
	});

	it("an applied write ends the live columns", async () => {
		const { ports } = realDispatch();
		const row = await thread({ status: "running", liveTurn: "answer" });

		expect(await ports.updateStatus(row.id, { status: "failed", error: "boom" })).toBe(true);

		expect(await read(row.id)).toMatchObject({ status: "failed", liveTurn: null, stopRequestedAt: null });
	});

	it("newerRun: two runs on one schedule, the newer with a workspace of one repo -> {number: 2, heads:[{name:'repo', head}]}; the newest run itself -> null (#673 w27)", async () => {
		const { ports } = realDispatch();
		const head = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
		const run1 = await thread({ scheduleId: "sch-n" }, Date.now() - 10_000);
		const run2 = await thread(
			{
				scheduleId: "sch-n",
				workspace: JSON.stringify({
					layout: "single",
					cwd: "/x/repo",
					repos: [
						{
							name: "repo",
							dir: "/x/repo",
							sourceKind: "url",
							url: "https://github.com/acme/repo",
							subPath: null,
							connectionId: null,
							head,
							branch: "main",
						},
					],
				}),
			},
			Date.now(),
		);

		const newer = await ports.newerRun(run1.id);
		expect(newer).toEqual({
			number: 2,
			heads: [{ name: "repo", head }],
		});

		const newest = await ports.newerRun(run2.id);
		expect(newest).toBeNull();
	});

	it("snapshotWith returns the repository's pinned credential when another saved token comes first", async () => {
		const { ports, service } = realDispatch();
		const {CredentialsService}=await import("../../integrations/api/crypto/credentials.service.js");
		const {GitCredentialService}=await import("../../integrations/api/git-credential.service.js");
		const {IntegrationsService}=await import("../../integrations/api/integrations.service.js");
		const {telemetryStub}=await import("../../../test/factories/index.js");
		const creds=new CredentialsService("0123456789abcdef".repeat(4));
		const gitCredentials = new GitCredentialService(prisma,creds,new IntegrationsService(prisma,creds,telemetryStub()));
		const integration = await prisma.integration.create({data:{templateId:"git-host-token",label:"Git host token"}});
		for(const id of ["first","pinned-conn-id"]) await prisma.connection.create({data:{
			id, integrationId:integration.id,label:id,status:"ACTIVE",createdAt:new Date(id==="first"?1000:2000),
			credentialsEnc:creds.encrypt({token:id}),connectionConfigEnc:creds.encrypt({host:"github.com"})
		}});
		const mockRepoSource = {
			snapshot: vi.fn(async () => ({
				path: "/mock/dest",
				head: "abcd1234ef5678",
				branch: "main",
			})),
		};
		Object.assign(service,{gitCredentials,repoSource:mockRepoSource});

		await prisma.repository.create({
			data: {
				sourceKind: "url",
				url: "https://github.com/acme/dispatch-test.git",
				fullName: "acme/dispatch-test",
				metadata: JSON.stringify({ credentialConnectionId: "pinned-conn-id" }),
			},
		});

		const res = await ports.snapshotWith(
			{
				sourceKind: "url",
				url: "https://github.com/acme/dispatch-test.git",
				connectionId: null,
				defaultBranch: "main",
			},
			"/target/dest",
		);

		expect(res.snap).toEqual({path:"/mock/dest",head:"abcd1234ef5678",branch:"main"});
		expect(res.credential).toMatchObject({source:"connection",connectionId:"pinned-conn-id",label:"token pinned-conn-id"});
		expect(mockRepoSource.snapshot).toHaveBeenCalledWith(
			expect.objectContaining({credential:expect.objectContaining({display:res.credential})}),
			"/target/dest",undefined,undefined,undefined,undefined
		);
	});

	describe("ports: recordHandoff updates agent details and clears usage (handoff-L10)", () => {
		it("updates harness, model, effort, acpSessionId and nulls usage (handoff-L10)", async () => {
			const { ports } = realDispatch();
			const row = await thread();

			await prisma.thread.update({
				where: { id: row.id },
				data: { usage: JSON.stringify({ used: 5, size: 10, at: "2026-10-21T08:00:00.000Z" }) },
			});

			await ports.recordHandoff(row.id, {
				harness: "codex",
				model: "gpt-x",
				effort: "high",
				acpSessionId: "s-2",
			});

			const updated = await read(row.id);
			expect(updated.harness).toBe("codex");
			expect(updated.model).toBe("gpt-x");
			expect(updated.effort).toBe("high");
			expect(updated.acpSessionId).toBe("s-2");
			expect(updated.usage).toBeNull();
		});
	});
});

describe("boot reconciliation of live rows against their jobs (T12, OBJ-020 window B)", () => {
	const ask = { text: "why the pool?", mode: "queue" as const, restore: restoreDone };

	async function boot() {
		const { service } = realDispatch();
		await startService(service);
		await stopService(service);
	}

	it("a pending follow-up whose job was cancelled is restored as stopped", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer" });
		await job(row.id, { resume: ask }, "cancelled");

		await boot();

		expect(await read(row.id)).toMatchObject({
			status: "completed",
			completedAt: new Date(restoreDone.completedAt),
			lastTurnOutcome: "stopped",
			liveTurn: null,
		});
	});

	it("a pending first run with no job ends failed: restarted before it was queued", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer" });

		await boot();

		expect(await read(row.id)).toMatchObject({
			status: "failed",
			error: "PrismaLens restarted before the run was queued",
			liveTurn: null,
		});
	});

	it("a running job whose row recorded a Stop ends cancelled, row and job alike (T6 after a restart, #804 OBJ-027)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", stopRequestedAt: new Date() });
		await job(row.id, {}, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({
			status: "cancelled",
			error: "Thread cancelled",
			stopRequestedAt: null,
			liveTurn: null,
		});
		// What GET /threads/:id/status serves as `job.state`.
		expect(await realDispatch().service.getJobStatus(row.id)).toMatchObject({ status: "cancelled" });
	});

	it.each([
		["a first run settled cancelled", { status: "cancelled", error: "Thread cancelled", completedAt: new Date() }, { resume: false }, "cancelled"],
		["a first run settled completed", { status: "completed", completedAt: new Date() }, { resume: false }, "succeeded"],
		["an Ask settled stopped", { status: "completed", lastTurnOutcome: "stopped" }, { resume: true }, "cancelled"],
		["an Ask settled answered", { status: "completed", lastTurnOutcome: "answered" }, { resume: true }, "succeeded"],
		["an Ask settled in error", { status: "completed", lastTurnOutcome: "error" }, { resume: true }, "failed"],
	] as const)(
		"%s, killed before its job completed: the job takes the row's outcome, no restart failure (#804 OBJ-027)",
		async (_name, settled, payload, outcome) => {
			const row = await thread(settled);
			await job(row.id, payload.resume ? { resume: ask } : {}, "running");

			await boot();

			expect(await read(row.id)).toMatchObject({ status: settled.status });
			const status = await realDispatch().service.getJobStatus(row.id);
			expect(status?.status).toBe(outcome);
			if (outcome !== "failed") expect(status?.error).not.toBe(RESTART_REASON);
		},
	);

	it("a follow-up whose Stop was recorded before the restart: standing put back, job cancelled (#804 OBJ-027)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", stopRequestedAt: new Date() });
		await job(row.id, { resume: ask }, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "completed", lastTurnOutcome: "stopped", stopRequestedAt: null });
		expect(await realDispatch().service.getJobStatus(row.id)).toMatchObject({ status: "cancelled" });
	});

	it("a running first run without a Stop, at a boot that could not read what the runs did, ends failed with the restart reason and logs why", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");
		const { service } = realDispatch();
		vi.spyOn(service as unknown as { bootContext: () => Promise<unknown> }, "bootContext").mockRejectedValueOnce(
			new Error("database busy"),
		);
		const warn = vi.spyOn(service["logger"], "warn").mockImplementation(() => {});

		await startService(service);
		await stopService(service);

		expect(await read(row.id)).toMatchObject({ status: "failed", error: RESTART_REASON, endReason: "interrupted" });
		expect(warn.mock.calls.map(([m]) => m)).toContain("Could not read the runs a stop cut off: database busy");
	});

	it("a boot whose cut write fails leaves the run for the next boot, which ends it with its cut (#1334 L3-01)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { turn: { id: "turn-c", retries: 0 } }, "running");
		const updateMany = prisma.thread.updateMany.bind(prisma.thread);
		const spy = vi.spyOn(prisma.thread, "updateMany").mockImplementation(((args: { data?: { cutTurnId?: unknown } }) => {
			if (args.data?.cutTurnId) throw new Error("the disk went away");
			return updateMany(args as never);
		}) as never);

		await boot();
		spy.mockRestore();
		await boot();

		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted", cutTurnId: "turn-c", cutCause: "restart" });
	});

	it("a follow-up cut off by a restart puts the finished run back with an error turn, and says so in the conversation", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { resume: ask }, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "completed", lastTurnOutcome: "error", liveTurn: null });
		const events = await prisma.threadEvent.findMany({ where: { threadId: row.id }, orderBy: { seq: "asc" } });
		expect(events.map((e) => JSON.parse(e.event).kind)).toEqual(["run_interrupted", "operator_message", "error"]);
		expect(JSON.parse(events[0]?.event ?? "{}").reason).toBe("restart");
	});

	it("an Ask on a stopped run cut off by a restart keeps it cancelled (T9 restart)", async () => {
		const stopped = { status: "cancelled" as const, completedAt: "2026-10-08T17:04:00.000Z", error: "Thread cancelled" };
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { resume: { ...ask, restore: stopped } }, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({
			status: "cancelled",
			error: "Thread cancelled",
			lastTurnOutcome: "error",
			liveTurn: null,
		});
	});

	it("leaves a row whose job is still pending to be claimed", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer" });
		await job(row.id, {}, "pending");

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "pending", liveTurn: "answer" });
	});
});

describe("denyAsksLeftWaiting and answerAsk (#673 w21)", () => {
	it("denyAsksLeftWaiting at the start appends exactly one restarted answer per unanswered ask (an answered one gets none), clears awaitingApprovalAt, and runs before failRunning", async () => {
		const { service } = realDispatch();
		const row = await thread({
			status: "running",
			liveTurn: "answer",
			awaitingApprovalAt: new Date("2026-10-09T10:00:00Z"),
		});
		await job(row.id, {}, "running");

		const answeredAskId = "11111111-1111-4111-8111-111111111111";
		const unansweredAskId = "22222222-2222-4222-8222-222222222222";
		const now = new Date().toISOString();

		await threadRuns.appendEvents(row.id, [
			{
				kind: "permission_ask",
				runId: row.id,
				branchId: "main",
				path: [],
				seq: 1,
				ts: now,
				askId: answeredAskId,
				title: "run command",
				detail: "npm test",
				toolKind: "bash",
				expiresAt: now,
			},
			{
				kind: "permission_answer",
				runId: row.id,
				branchId: "main",
				path: [],
				seq: 2,
				ts: now,
				askId: answeredAskId,
				outcome: "approved",
			},
			{
				kind: "permission_ask",
				runId: row.id,
				branchId: "main",
				path: [],
				seq: 3,
				ts: now,
				askId: unansweredAskId,
				title: "run command",
				detail: "npm build",
				toolKind: "bash",
				expiresAt: now,
			},
		]);

		const callOrder: string[] = [];
		let awaitingApprovalAtWhenFailRunningCalled: Date | null = new Date();

		const originalFailRunning = service["store"].failRunning.bind(service["store"]);
		vi.spyOn(service["store"], "failRunning").mockImplementation(async (reason) => {
			callOrder.push("failRunning");
			const r = await prisma.thread.findUnique({
				where: { id: row.id },
				select: { awaitingApprovalAt: true },
			});
			awaitingApprovalAtWhenFailRunningCalled = r?.awaitingApprovalAt ?? null;
			return originalFailRunning(reason);
		});

		const originalDeny = (service as unknown as { denyAsksLeftWaiting: () => Promise<void> })["denyAsksLeftWaiting"].bind(service);
		vi.spyOn(service as unknown as { denyAsksLeftWaiting: () => Promise<void> }, "denyAsksLeftWaiting").mockImplementation(async () => {
			callOrder.push("denyAsksLeftWaiting");
			return originalDeny();
		});

		await startService(service);
		await stopService(service);

		expect(callOrder).toEqual(["denyAsksLeftWaiting", "failRunning"]);
		expect(awaitingApprovalAtWhenFailRunningCalled).toBeNull();

		const updatedRow = await read(row.id);
		expect(updatedRow.awaitingApprovalAt).toBeNull();

		const events = await prisma.threadEvent.findMany({
			where: { threadId: row.id },
			orderBy: { seq: "asc" },
		});
		const parsedEvents = events.map((e) => JSON.parse(e.event));
		const answers = parsedEvents.filter((e: { kind: string }) => e.kind === "permission_answer");

		expect(answers).toHaveLength(2);
		expect(answers[0]).toMatchObject({
			askId: answeredAskId,
			outcome: "approved",
		});
		expect(answers[1]).toMatchObject({
			askId: unansweredAskId,
			outcome: "restarted",
			branchId: "main",
		});
	});

	it("answerAsk returns null with no receiver", async () => {
		const { service } = realDispatch();
		expect(await service.answerAsk("inv-unknown", "ask-1", {
				kind: "permission",
				decision: "approve",
			})).toBeNull();
	});
});

describe("pending jobs claimed after a boot (T14, OBJ-021)", () => {
	it("one pending job of each form boots, claims, and every form answers as a chat turn", async () => {
		const { service, ports } = realDispatch();
		await startService(service);
		await stopService(service);

		// Booted: every legacy row still waits for its claim, intent unknown.
		for (const id of Object.values(legacy)) expect(await read(id)).toMatchObject({ status: "pending", liveTurn: null });

		const claimed = await new PrismaJobStore(prisma.job as never).claim("spec", 10);
		expect(claimed.map((j) => j.threadId).sort()).toEqual(Object.values(legacy).sort());
		for (const j of claimed) {
			const payload = JSON.parse(j.payload) as ThreadJobData;
			await createPrismaThreadStore(ports, {
				threadId: j.threadId,
				runId: j.threadId,
				...(payload.resume ? { resume: { note: "" } } : {}),
			}).create();
		}

		// A job from before the column existed runs as an answer.
		for (const id of Object.values(legacy)) expect((await read(id)).liveTurn).toBe("answer");
	});
});

describe("scheduled checks never see each other (#979)", () => {
	const SINGLE = JSON.stringify({
		layout: "single",
		cwd: "/x/repo",
		repos: [
			{
				name: "repo",
				dir: "/x/repo",
				sourceKind: "url",
				url: "https://github.com/acme/repo",
				subPath: null,
				connectionId: null,
				head: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
				branch: "main",
			},
		],
	});

	async function check(scheduleId: string, data: Row = {}, at = Date.now()) {
		return prisma.thread.create({
			data: {
				scheduleId,
				status: "completed",
				triggerType: "scheduled",
				harness: "opencode",
				acpSessionId: "ses_1",
				workspace: JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }),
				createdAt: new Date(at),
				...data,
			},
		});
	}

	it("startOrGet returns only the same schedule's live run, and starts one for another schedule", async () => {
		const a = await check("sch-a", { status: "running" });

		const same = await threadRuns.startOrGet({ scheduleId: "sch-a" } as never);
		const other = await threadRuns.startOrGet({ scheduleId: "sch-b" } as never);

		expect(same).toMatchObject({ created: false, thread: { id: a.id } });
		expect(other.created).toBe(true);
		expect(other.thread).toMatchObject({ scheduleId: "sch-b" });
	});

	it("Run #N counts only the schedule's own runs", async () => {
		const a1 = await check("sch-a", {}, Date.now() - 30_000);
		await check("sch-b", {}, Date.now() - 20_000);
		const a2 = await check("sch-a", {}, Date.now() - 10_000);

		expect(await threadRuns.runNumber(a1)).toBe(1);
		expect(await threadRuns.runNumber(a2)).toBe(2);
	});

	it("newerRun looks at the schedule's own newer run, not another schedule's", async () => {
		const { ports } = realDispatch();
		const a1 = await check("sch-a", {}, Date.now() - 30_000);
		await check("sch-b", { workspace: SINGLE }, Date.now() - 10_000);

		expect(await ports.newerRun(a1.id)).toBeNull();

		const a2 = await check("sch-a", { workspace: SINGLE }, Date.now() - 5_000);
		expect(await ports.newerRun(a1.id)).toMatchObject({ number: 2 });
		expect(await ports.newerRun(a2.id)).toBeNull();
	});

	it("a resume is blocked only by a live run of the same schedule", async () => {
		const { service } = realDispatch();
		const older = await check("sch-a", {}, Date.now() - 60_000);
		await check("sch-b", { status: "running", liveTurn: "answer" });

		expect(await service.resumeThread(older.id, fromPerson("why?"), "queue")).toBe(true);
		await prisma.thread.update({ where: { id: older.id }, data: { status: "completed", liveTurn: null } });
		await check("sch-a", { status: "running", liveTurn: "answer" });

		await expect(service.resumeThread(older.id, fromPerson("why?"), "queue")).rejects.toThrow(
			"Run #2 is working; message it or stop it.",
		);
	});

	it("a resume of a check carries its frozen subject, so the follow-up is still a scheduled check", async () => {
		const { service } = realDispatch();
		const scheduled = {
			scheduleId: "sch-a",
			revision: 2,
			subject: "none" as const,
			repos: [],
		};
		const run = await check("sch-a", {
			configSnapshot: JSON.stringify({ ...scheduled, brief: "Look at p99.", harness: "opencode", model: null, effort: null }),
		});
		await prisma.job.create({
			data: { threadId: run.id, payload: "{}", status: "succeeded" },
		});

		expect(await service.resumeThread(run.id, fromPerson("and now?"), "queue")).toBe(true);

		const payload = JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: run.id } })).payload);
		expect(payload).toMatchObject({ scheduled });
		expect(payload).not.toHaveProperty("brief");
	});

	it("boot keeps one live run per schedule, not one for all of them", async () => {
		const { service } = realDispatch();
		const aOld = await check("sch-a", { status: "pending", liveTurn: "answer" }, Date.now() - 60_000);
		const aNew = await check("sch-a", { status: "pending", liveTurn: "answer" });
		const b = await check("sch-b", { status: "pending", liveTurn: "answer" }, Date.now() - 30_000);
		for (const r of [aOld, aNew, b])
			await prisma.job.create({ data: { threadId: r.id, payload: "{}", status: "pending" } });

		await startService(service);
		await stopService(service);

		expect((await read(aNew.id)).status).toBe("pending");
		expect((await read(b.id)).status).toBe("pending");
		expect((await read(aOld.id)).status).not.toBe("pending");
	});
});

describe("boot takes up the runs a restart cut off (#981)", () => {
	const ask = { text: "why the pool?", mode: "queue" as const, restore: restoreDone };

	function recovering(opts: { enabled?: boolean; contained?: boolean; previous?: { startedAt: Date; lastAliveAt: Date; stoppedCleanly: boolean } | null } = {}) {
		const attach = vi.fn();
		const service = new DispatchService(
			fakeBus() as never,
			{ attach } as never,
			threadRuns,
			{
				resolveSelection: async (asked: { harness?: string }) => ({ runnable: true, harness: asked.harness ?? "opencode", auto: false }),
				checkedOutcome: () => null,
				getSettings: vi.fn(async () => ({})),
				effectiveChoice: vi.fn(async () => ({ accessLevel: "full" })),
				resumeAfterRestart: vi.fn(async () => opts.enabled ?? true),
				resolveInstance: vi.fn(async () => ({})),
			} as never,
			{} as never,
			prisma,
			{} as never,
			{ isEnabled: vi.fn(async () => true), capture: vi.fn(async () => {}), captureFinished: vi.fn(async () => {}) } as never,
			undefined,
			undefined,
			{
				lastRestart: () => ({
					bootedAt: new Date(),
					previous:
						opts.previous === undefined
							? { startedAt: new Date(Date.now() - 3_600_000), lastAliveAt: new Date(Date.now() - 22 * 60_000), stoppedCleanly: false }
							: opts.previous,
				}),
			} as never,
		);
		vi.spyOn(service["dispatcher"], "tick").mockResolvedValue(undefined);
		vi.spyOn(service["dispatcher"], "start").mockImplementation(() => {});
		// The receipt rule has its own tests; here the old agent is gone unless a test says otherwise.
		vi.spyOn(service, "previousGone").mockResolvedValue(opts.contained ?? true);
		return { service, attach };
	}

	async function boot(opts?: Parameters<typeof recovering>[0]) {
		const { service } = recovering(opts);
		await startService(service);
		await stopService(service);
		return service;
	}

	const payloadOf = async (id: string) =>
		JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: id } })).payload) as ThreadJobData;

	async function event(threadId: string, seq: number, body: Record<string, unknown>, at = new Date()) {
		await prisma.threadEvent.create({
			data: { threadId, seq, branchId: "run", event: JSON.stringify(body), createdAt: at },
		});
	}

	const auto = (attempt: number) => ({
		attempt,
		by: "auto" as const,
		stoppedAt: new Date().toISOString(),
		lastActivityAt: new Date().toISOString(),
	});
	const recoveryOf = (attempt: number) => ({
		text: "PrismaLens restarted.",
		mode: "queue" as const,
		kind: "continue" as const,
		restore: { status: "failed" as const, completedAt: null, error: RESTART_REASON },
		restart: auto(attempt),
	});

	it("a first run cut off mid-work is re-armed as the same turn, row and job in one go at startup", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { accessLevel: "supervised" }, "running");
		const before = Date.now();

		const service = await boot();

		expect(await read(row.id)).toMatchObject({ status: "pending", endReason: "interrupted", liveTurn: "answer", error: null });
		const j = await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } });
		expect(j.status).toBe("pending");
		expect(j.runAt.getTime()).toBeLessThanOrEqual(Date.now());
		expect(j.runAt.getTime()).toBeGreaterThanOrEqual(before);
		const p = await payloadOf(row.id);
		expect(p.accessLevel).toBe("supervised");
		expect(p.resume).toMatchObject({
			text: "PrismaLens restarted.",
			mode: "queue",
			to: { harness: "opencode" },
			restore: { status: "failed", error: RESTART_REASON },
			restart: { attempt: 1, by: "auto" },
		});
		const summary = await service.restartSummary();
		expect(summary?.resumed.find((r) => r.threadId === row.id)).toMatchObject({ title: "" });
	});

	it("a crash's stop is no earlier than the run's last event, so the last minute is not called the gap", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");
		const heartbeat = new Date(Date.now() - 22 * 60_000);
		const lastEvent = new Date(heartbeat.getTime() + 40_000);
		await event(row.id, 0, { kind: "agent_step", text: "reading", toolCalls: [] }, lastEvent);

		await boot({ previous: { startedAt: new Date(Date.now() - 3_600_000), lastAliveAt: heartbeat, stoppedCleanly: false } });

		expect((await payloadOf(row.id)).resume?.restart).toMatchObject({
			stoppedAt: lastEvent.toISOString(),
			lastActivityAt: lastEvent.toISOString(),
		});
	});

	it("a scheduled check with no title is named in the summary with an empty title", async () => {
		const row = await prisma.thread.create({
			data: { scheduleId: "sch-a", triggerType: "scheduled", status: "running", liveTurn: "answer", harness: "opencode", acpSessionId: "ses_1", workspace: JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }) },
		});
		await prisma.job.create({ data: { threadId: row.id, payload: JSON.stringify({ threadId: row.id }), status: "running" } });

		const service = await boot();

		const summary = await service.restartSummary();
		const ref = [...(summary?.resumed ?? []), ...(summary?.skipped ?? [])].find((r) => r.threadId === row.id);
		expect(ref).toEqual({ threadId: row.id, title: "" });
	});

	it("a run the operator stopped stays stopped", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", stopRequestedAt: new Date() });
		await job(row.id, {}, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "cancelled", error: "Thread cancelled" });
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).status).toBe("cancelled");
	});

	it("a run waiting on the operator's answer: the ask is closed as restarted, and the run resumes", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", awaitingApprovalAt: new Date() });
		await job(row.id, {}, "running");
		const askId = "33333333-3333-4333-8333-333333333333";
		const ts = new Date().toISOString();
		await threadRuns.appendEvents(row.id, [
			{ kind: "permission_ask", runId: row.id, branchId: "main", path: [], seq: 1, ts, askId, title: "Run kubectl rollout restart", detail: null, toolKind: "bash", expiresAt: ts } as never,
		]);

		await boot();

		const events = await prisma.threadEvent.findMany({ where: { threadId: row.id } });
		expect(events.map((e) => JSON.parse(e.event)).find((e) => e.kind === "permission_answer")).toMatchObject({ askId, outcome: "restarted" });
		expect(await read(row.id)).toMatchObject({ status: "pending", awaitingApprovalAt: null });
	});

	it("a scheduled run keeps its agent and its own level, never Settings' (#818)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", triggerType: "scheduled", accessLevel: "auto" });
		await job(row.id, { startedBy: "schedule", accessLevel: "auto", harness: "opencode", model: "fake/scripted" }, "running");

		await boot();

		expect(await payloadOf(row.id)).toMatchObject({ startedBy: "schedule", accessLevel: "auto", harness: "opencode", model: "fake/scripted" });
	});

	it("an interrupted Ask on a finished run keeps the run's own standing to fall back to, and asks the question again (OBJ-012)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { resume: ask }, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "pending", liveTurn: "answer" });
		expect((await payloadOf(row.id)).resume).toMatchObject({ text: "why the pool?", restore: restoreDone, restart: { attempt: 1 } });
	});

	it("not resumed when the setting is off: interrupted, with the reason", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");

		const service = await boot({ enabled: false });

		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted", error: "Not resumed: Resume after a restart is off in Settings." });
		expect((await service.restartSummary())?.skipped.map((s) => s.threadId)).toContain(row.id);
	});

	it.each([
		["the agent took", true, ["message:true", "error"]],
		["the agent never got", false, ["message:false", "error"]],
	] as const)("a crash during a follow-up whose message %s: it shows once, and reads delivered only if taken", async (_name, taken, shown) => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { resume: { text: "why the pool?", mode: "queue", restore: restoreDone } }, "running");
		const claimedAt = new Date(Date.now() - 60_000);
		await prisma.job.update({ where: { threadId: row.id }, data: { claimedAt } });
		// An earlier turn's message is not this one's.
		await event(row.id, 1, { kind: "operator_message", text: "first", mode: "queue", delivered: true }, new Date(claimedAt.getTime() - 60_000));
		if (taken) await event(row.id, 2, { kind: "operator_message", text: "why the pool?", mode: "queue", delivered: true });

		await boot({ enabled: false });

		const events = (await prisma.threadEvent.findMany({ where: { threadId: row.id, seq: { gt: 1 } }, orderBy: { seq: "asc" } })).map(
			(e) => JSON.parse(e.event) as { kind: string; delivered?: boolean },
		);
		expect(
			events.flatMap((e) => (e.kind === "operator_message" ? [`message:${e.delivered}`] : e.kind === "error" ? ["error"] : [])),
		).toEqual(shown);
	});

	it("not resumed when it stopped working more than a day ago", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");
		await event(row.id, 1, { kind: "agent_step", text: "x", toolCalls: [] }, new Date(Date.now() - 50 * 3_600_000));

		await boot();

		expect((await read(row.id)).error).toMatch(/^Not resumed: PrismaLens was off for 2 days/);
	});

	it("a crash loop stops at the cap: a fourth recovery of the same turn is not made", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(3) }, "running");

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted" });
		expect((await read(row.id)).error).toMatch(/^Not resumed: PrismaLens stopped again during each of the last 3 resumes/);
	});

	it("a crash loop: a start within two minutes of one that resumed runs resumes none", async () => {
		const previousStart = new Date(Date.now() - 60_000);
		const value = JSON.stringify({ at: previousStart.toISOString(), stoppedAt: null, resumed: [{ threadId: "x", title: "t" }], skipped: [] });
		await prisma.setting.upsert({
			where: { key: "runtime.lastRecovery" },
			update: { value },
			create: { key: "runtime.lastRecovery", type: "json", category: "general", value },
		});
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");

		await boot({ previous: { startedAt: previousStart, lastAliveAt: new Date(Date.now() - 10_000), stoppedCleanly: false } });

		expect((await read(row.id)).error).toMatch(/^Not resumed: PrismaLens stopped again within 2 minutes/);
	});

	it("a recovery an earlier boot re-armed but never started is checked again (OBJ-013)", async () => {
		const kept = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(kept.id, { resume: recoveryOf(1) }, "pending");

		await boot({ enabled: false });

		expect(await read(kept.id)).toMatchObject({ status: "failed", endReason: "interrupted", error: "Not resumed: Resume after a restart is off in Settings." });
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: kept.id } })).status).toBe("cancelled");

		const again = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(again.id, { resume: recoveryOf(1) }, "pending");
		const before = Date.now();
		await boot();
		expect(await read(again.id)).toMatchObject({ status: "pending" });
		const runAt = (await prisma.job.findUniqueOrThrow({ where: { threadId: again.id } })).runAt.getTime();
		expect(runAt).toBeGreaterThanOrEqual(before);
		expect(runAt).toBeLessThanOrEqual(Date.now());
	});

	it("a Resume the user clicked past the cap survives a restart before it starts (#1334 L3)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: { ...recoveryOf(4), restart: { ...auto(4), by: "operator" as const, cause: "agent_exit" as const } } }, "pending");
		const before = Date.now();

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "pending", error: null });
		const j = await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } });
		expect(j.status).toBe("pending");
		expect(j.runAt.getTime()).toBeGreaterThanOrEqual(before);
		expect(j.runAt.getTime()).toBeLessThanOrEqual(Date.now());
	});

	it("a turn that recorded branch_done before the stop is not run again (OBJ-004)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");
		await prisma.job.update({ where: { threadId: row.id }, data: { claimedAt: new Date(Date.now() - 60_000) } });
		await event(row.id, 0, { kind: "branch_done" });

		await boot();

		expect((await read(row.id)).status).not.toBe("pending");
		expect((await payloadOf(row.id)).resume?.restart).toBeUndefined();
	});

	it("a run with no event is as old as its claim, not as new as the boot (OBJ-006)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, {}, "running");
		await prisma.job.update({ where: { threadId: row.id }, data: { claimedAt: new Date(Date.now() - 2 * 24 * 3_600_000) } });

		await boot();

		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted" });
		expect((await read(row.id)).error).toMatch(/^Not resumed: PrismaLens was off for 2 days/);
	});

	it("a recovery that left no agent event keeps the age it carried, not its new claim's (OBJ-006)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", endReason: "interrupted" });
		const carried = { ...auto(1), lastActivityAt: new Date(Date.now() - 46 * 3_600_000).toISOString() };
		await job(row.id, { resume: { ...recoveryOf(1), restart: carried } }, "running");
		await prisma.job.update({ where: { threadId: row.id }, data: { claimedAt: new Date(Date.now() - 23 * 3_600_000) } });

		await boot();

		expect((await read(row.id)).error).toMatch(/^Not resumed: PrismaLens was off for/);
	});

	it("a refused recovery writes no line as the user's, and a pending one whose run ended is cancelled (OBJ-009, OBJ-013)", async () => {
		const kept = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(kept.id, { resume: recoveryOf(1) }, "pending");
		const ended = await thread({ status: "failed", endReason: "interrupted", error: "Not resumed: x" });
		await job(ended.id, { resume: recoveryOf(1) }, "pending");

		await boot({ enabled: false });

		const kinds = (await prisma.threadEvent.findMany({ where: { threadId: kept.id } })).map((e) => JSON.parse(e.event).kind);
		expect(kinds).toEqual(["error"]);
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: ended.id } })).status).toBe("cancelled");
		expect((await read(ended.id)).error).toBe("Not resumed: x");
	});

	it("a pending recovery whose check throws is refused, never run unchecked (OBJ-013)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(1) }, "pending");
		const { service } = recovering();
		vi.spyOn(service as never as { planFollowUp: () => Promise<never> }, "planFollowUp").mockRejectedValue(new Error("db busy"));

		await startService(service);
		await stopService(service);

		expect(await read(row.id)).toMatchObject({ status: "failed", error: "Not resumed: the check before resuming could not run: db busy" });
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).status).toBe("cancelled");
	});

	it("PrismaLens's own restart message is not activity: a recovery chain keeps the age of the agent's last step (OBJ-006)", async () => {
		const row = await thread({ status: "running", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: { ...recoveryOf(1), restart: { ...auto(1), lastActivityAt: new Date(Date.now() - 46 * 3_600_000).toISOString() } } }, "running");
		await event(row.id, 0, { kind: "agent_step", text: "x", toolCalls: [] }, new Date(Date.now() - 46 * 3_600_000));
		await event(row.id, 1, { kind: "operator_message", text: "PrismaLens stopped at…", mode: "queue", via: { restart: { stoppedAt: "x", resumedAt: "y", by: "auto" } } }, new Date(Date.now() - 23 * 3_600_000));

		await boot();

		expect((await read(row.id)).error).toMatch(/^Not resumed: PrismaLens was off for/);
	});

	it("when the pending recoveries cannot even be listed, they are held for the next start, never run unchecked (OBJ-013)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(1) }, "pending");
		const { service } = recovering();
		const findMany = prisma.job.findMany.bind(prisma.job);
		const spy = vi.spyOn(prisma.job, "findMany").mockImplementation(((args: { select?: { payload?: boolean } }) =>
			args?.select?.payload ? Promise.reject(new Error("database is locked")) : findMany(args as never)) as never);

		await startService(service);
		await stopService(service);
		spy.mockRestore();

		const j = await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } });
		expect(j.status).toBe("pending");
		expect(j.runAt.getUTCFullYear()).toBe(9999);
	});

	it("when recoveries can be neither checked nor parked, dispatch is held until a check succeeds (OBJ-013)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(1) }, "pending");
		const { service } = recovering();
		const findMany = prisma.job.findMany.bind(prisma.job);
		const listing = vi.spyOn(prisma.job, "findMany").mockImplementation(((args: { select?: { payload?: boolean } }) =>
			args?.select?.payload ? Promise.reject(new Error("database is locked")) : findMany(args as never)) as never);
		const updateMany = prisma.job.updateMany.bind(prisma.job);
		const parking = vi.spyOn(prisma.job, "updateMany").mockImplementation(((args: { data?: { runAt?: Date } }) =>
			args?.data?.runAt ? Promise.reject(new Error("database is locked")) : updateMany(args as never)) as never);
		const timers = vi.spyOn(globalThis, "setInterval");

		await startService(service);

		expect(service["dispatcher"]["held"]).toBe(true);
		listing.mockRestore();
		parking.mockRestore();
		const retry = timers.mock.calls.find(([, ms]) => ms === 10_000)?.[0] as () => void;
		timers.mockRestore();
		retry();
		await vi.waitFor(() => expect(service["dispatcher"]["held"]).toBe(false));
		await stopService(service);
	});

	it("a refusal that could be neither written nor parked is tried again before dispatch is let go (OBJ-013)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(1) }, "pending");
		const { service } = recovering({ enabled: false });
		const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error("database is locked"));
		const updateMany = prisma.job.updateMany.bind(prisma.job);
		const parking = vi.spyOn(prisma.job, "updateMany").mockImplementation(((args: { data?: { runAt?: Date } }) =>
			args?.data?.runAt ? Promise.reject(new Error("database is locked")) : updateMany(args as never)) as never);
		const timers = vi.spyOn(globalThis, "setInterval");

		await startService(service);
		expect(service["dispatcher"]["held"]).toBe(true);
		transaction.mockRestore();
		parking.mockRestore();
		const retry = timers.mock.calls.find(([, ms]) => ms === 10_000)?.[0] as () => void;
		timers.mockRestore();
		retry();

		await vi.waitFor(() => expect(service["dispatcher"]["held"]).toBe(false));
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).status).toBe("cancelled");
		expect((await read(row.id)).error).toBe("Not resumed: Resume after a restart is off in Settings.");
		await stopService(service);
	});

	it("a recheck that settles its last recovery after a stop began starts no run", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(1) }, "pending");
		const ended = await thread({ status: "failed" });
		await prisma.checkoutLease.create({
			data: { canonicalPath: `/left-${ended.id}`, threadId: ended.id, generation: "g" },
		});
		const { service } = recovering({ enabled: false });
		const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error("database is locked"));
		const updateMany = prisma.job.updateMany.bind(prisma.job);
		const parking = vi.spyOn(prisma.job, "updateMany").mockImplementation(((args: { data?: { runAt?: Date } }) =>
			args?.data?.runAt ? Promise.reject(new Error("database is locked")) : updateMany(args as never)) as never);
		const timers = vi.spyOn(globalThis, "setInterval");
		await startService(service);
		const loop = (every: number) => timers.mock.calls.find(([, ms]) => ms === every)?.[0] as () => void;
		const [recheck, retryLeases] = [loop(10_000), loop(60_000)];
		timers.mockRestore();
		transaction.mockRestore();
		parking.mockRestore();
		// Dispatch runs for real from here, with a job of someone else's waiting to be claimed.
		const waiting = await thread({ status: "pending", liveTurn: "answer" });
		await job(waiting.id, {}, "pending");
		const started: string[] = [];
		env.runner = (claimed) => {
			started.push(claimed.threadId);
			let end = () => {};
			const done = new Promise<{ outcome: "cancelled" }>((resolve) => {
				end = () => resolve({ outcome: "cancelled" });
			});
			return { done, kill: end, cancel: end };
		};
		onTestFinished(() => {
			env.runner = null;
		});
		vi.mocked(service["dispatcher"].tick).mockRestore();
		// Both passes are under way when the stop begins, and the lease one outlasts the recheck.
		let refuse!: () => void;
		const refusal = new Promise<void>((resolve) => {
			refuse = resolve;
		});
		const real = prisma.$transaction;
		let refusing!: () => void;
		const underRefusal = new Promise<void>((resolve) => {
			refusing = resolve;
		});
		const transactions = vi.spyOn(prisma, "$transaction").mockImplementation((async (...args: Parameters<typeof real>) => {
			refusing();
			await refusal;
			return real(...args);
		}) as never);
		let list!: () => void;
		const listed = new Promise<never[]>((resolve) => {
			list = () => resolve([]);
		});
		let listing!: () => void;
		const underListing = new Promise<void>((resolve) => {
			listing = resolve;
		});
		const leases = vi.spyOn(prisma.checkoutLease, "findMany").mockImplementationOnce((() => {
			listing();
			return listed;
		}) as never);
		recheck();
		retryLeases();
		await Promise.all([underRefusal, underListing]);

		const stopping = stopService(service);
		refuse();
		await vi.waitFor(async () =>
			expect((await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).status).toBe("cancelled"),
		);
		// Time enough for dispatch to claim the waiting job, were it let go.
		await new Promise((r) => setTimeout(r, 300));
		list();
		await stopping;
		transactions.mockRestore();
		leases.mockRestore();

		expect(started).toEqual([]);
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: waiting.id } })).status).toBe("pending");
		await prisma.job.delete({ where: { threadId: waiting.id } });
		await prisma.checkoutLease.deleteMany({ where: { threadId: ended.id } });
	});

	it("a stop during a lease retry kills the live run, ends the containment its last write waits behind, and keeps the lease", async () => {
		const run = await thread({ status: "failed", acpSessionId: "ses_1" });
		await prisma.checkoutLease.create({
			data: { canonicalPath: `/held-${run.id}`, threadId: run.id, generation: "g" },
		});
		const { service } = recovering();
		// The boot's own try fails, so the lease is left for the retry.
		vi.mocked(service.previousGone).mockRejectedValue(new Error("listing failed"));
		const timers = vi.spyOn(globalThis, "setInterval");
		await startService(service);
		const retry = timers.mock.calls.find(([, ms]) => ms === 60_000)?.[0] as () => void;
		timers.mockRestore();
		const ended: string[] = [];
		const live = await thread({ status: "running", liveTurn: "answer" });
		const j = await job(live.id, {}, "running");
		env.runner = () => {
			let end!: (outcome: { outcome: "cancelled" }) => void;
			const done = new Promise<{ outcome: "cancelled" }>((resolve) => {
				end = resolve;
			});
			const kill = () => {
				ended.push("run killed");
				// The retry's open transaction holds the database, so this write lands only after it.
				void prisma.thread.update({ where: { id: live.id }, data: { error: "last words" } }).then(() => {
					ended.push("run wrote");
					end({ outcome: "cancelled" });
				});
			};
			return { done, kill, cancel: kill };
		};
		onTestFinished(() => {
			env.runner = null;
		});
		service["dispatcher"]["startJob"]({ id: j.id, kind: j.kind, threadId: live.id, payload: j.payload, priority: j.priority, attempts: 1 });
		expect(service["dispatcher"].running).toBe(1);
		// Ends only when told to; its own limit is 20 seconds.
		const contained = vi.fn(
			(_id: string, _session: string | null, signal?: AbortSignal) =>
				new Promise<boolean>((resolve) =>
					signal?.addEventListener("abort", () => {
						ended.push("containment");
						resolve(false);
					}),
				),
		);
		vi.mocked(service.previousGone).mockImplementation(contained);
		retry();
		await vi.waitFor(() => expect(contained).toHaveBeenCalledTimes(1));

		const stopping = stopService(service).then(() => "stopped");
		const outcome = await Promise.race([stopping, new Promise((r) => setTimeout(r, 3_000, "still waiting"))]);

		expect({ outcome, ended }).toEqual({ outcome: "stopped", ended: ["run killed", "containment", "run wrote"] });
		expect((await read(live.id)).error).toBe("last words");
		expect(service["dispatcher"].running).toBe(0);
		// Its job stays claimed, so the next start reads it as cut off and not as stopped by a person.
		expect((await prisma.job.findUniqueOrThrow({ where: { id: j.id } })).status).toBe("running");
		await prisma.job.delete({ where: { id: j.id } });
		expect(await prisma.checkoutLease.count({ where: { threadId: run.id } })).toBe(1);
		await prisma.checkoutLease.deleteMany({ where: { threadId: run.id } });
	});

	it("an agent that had a session but left no pid receipt is not proven gone (OBJ-010)", async () => {
		const service = new DispatchService(fakeBus() as never, {} as never, threadRuns, {} as never, {} as never, prisma, {} as never, {} as never);
		expect(await service.previousGone("no-receipt-run", "ses_1")).toBe(false);
		expect(await service.previousGone("no-receipt-run", null)).toBe(true);
	});

	it("previousGone logs a missing receipt apart from an unreadable one (#1334 WINRR1)", async () => {
		const service = new DispatchService(fakeBus() as never, {} as never, threadRuns, {} as never, {} as never, prisma, {} as never, {} as never);
		const warn = vi.spyOn(service["logger"], "warn").mockImplementation(() => {});
		mkdirSync(runDirFor("garbled-receipt-run"), { recursive: true });
		writeFileSync(join(runDirFor("garbled-receipt-run"), "harness.pid"), '{"pid":');

		expect(await service.previousGone("missing-receipt-run", "ses_1")).toBe(false);
		expect(await service.previousGone("garbled-receipt-run", "ses_1")).toBe(false);

		expect(warn.mock.calls.map(([m]) => m)).toEqual([
			"The agent of run missing-receipt-run is not proven gone: no-receipt",
			"The agent of run garbled-receipt-run is not proven gone: unreadable-receipt",
		]);
	});

	it("many runs at once are all re-armed; the dispatcher's cap paces them", async () => {
		const ids: string[] = [];
		for (let i = 0; i < 6; i++) {
			const row = await thread({ status: "running", liveTurn: "answer" });
			await job(row.id, {}, "running");
			ids.push(row.id);
		}

		await boot();

		for (const id of ids) expect(await read(id)).toMatchObject({ status: "pending" });
	});

	it("Resume on a run left interrupted re-arms it as the operator's, now; any other run is refused", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-1", cutCause: "restart", error: "Not resumed: x" });
		await job(row.id, {}, "failed");
		const { service } = recovering();

		await service.resumeInterrupted(row.id, "turn-1");

		expect(await read(row.id)).toMatchObject({ status: "pending", endReason: "interrupted", cutTurnId: null, cutCause: null });
		expect((await payloadOf(row.id)).resume).toMatchObject({ restart: { attempt: 1, by: "operator" } });

		const done = await thread({ status: "completed" });
		await job(done.id, {}, "succeeded");
		await expect(service.resumeInterrupted(done.id, "turn-1")).rejects.toThrow(
			new FollowUpRefused("Only an interrupted turn can be resumed."),
		);
	});

	it("a message typed on a cut turn waits for the old agent as Resume does, then goes through", async () => {
		const row = await thread({ status: "completed", cutTurnId: "turn-1", cutCause: "restart", acpSessionId: "ses_1" });
		await job(row.id, {}, "succeeded");
		mkdirSync(runDirFor(row.id), { recursive: true });
		receipts.writeReceipt(runDirFor(row.id), 4120);
		const { service } = recovering();
		const gone = vi.mocked(service.previousGone).mockResolvedValue(false);
		const send = () => service.resumeThread(row.id, fromPerson("go on"), "queue");

		await expect(send()).rejects.toThrow(
			new FollowUpRefused("OpenCode from before the restart may still be running. Send again once it has stopped."),
		);
		expect(await read(row.id)).toMatchObject({ status: "completed", cutTurnId: "turn-1" });
		expect(gone).toHaveBeenLastCalledWith(row.id, "ses_1");

		gone.mockResolvedValue(true);
		expect(await send()).toBe(true);
		expect(await read(row.id)).toMatchObject({ status: "pending", cutTurnId: null });
	});

	it("a message on a stopped turn waits too while the agent's receipt is still there", async () => {
		const row = await thread({ status: "cancelled", acpSessionId: "ses_1" });
		await job(row.id, {}, "cancelled");
		const { service } = recovering();
		vi.mocked(service.previousGone).mockResolvedValue(false);
		mkdirSync(runDirFor(row.id), { recursive: true });
		writeFileSync(join(runDirFor(row.id), "harness.pid"), JSON.stringify({ pid: 1, startedAt: 1 }));
		await expect(service.resumeThread(row.id, fromPerson("go on"), "queue")).rejects.toThrow(
			new FollowUpRefused("OpenCode from before the restart may still be running. Send again once it has stopped."),
		);
	});

	it("a message on a turn that ended is never held for an agent", async () => {
		const row = await thread({ status: "completed", acpSessionId: "ses_1" });
		await job(row.id, {}, "succeeded");
		const { service } = recovering();
		vi.mocked(service.previousGone).mockResolvedValue(false);
		expect(await service.resumeThread(row.id, fromPerson("go on"), "queue")).toBe(true);
	});

	it("Resume refuses a thread whose login was removed, and leaves the thread and its job as they were", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-1", cutCause: "restart", error: "Not resumed: x", agentInstance: "cgone00000000000000000001" });
		await job(row.id, {}, "failed");
		const jobBefore = await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } });
		const { service } = recovering();

		const outcome = await service.resumeInterrupted(row.id, "turn-1").catch((e: unknown) => e);

		expect({ type: (outcome as Error | undefined)?.constructor, message: (outcome as Error | undefined)?.message }).toEqual({
			type: FollowUpRefused,
			message: "Agent instance cgone00000000000000000001 does not exist. Choose another agent in Settings → Agents.",
		});
		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted", cutTurnId: "turn-1", cutCause: "restart", error: "Not resumed: x" });
		expect(await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).toEqual(jobBefore);
	});

	it("a follow-up a restart cut keeps its standing and its cut turn, and Resume continues that turn once (#1334 L3-01)", async () => {
		const TURN = "6f1c2f9e-3f0a-4a54-9a51-0c2b9a8f0e11";
		const row = await thread({ status: "running", liveTurn: "answer" });
		await job(row.id, { resume: ask, turn: { id: TURN, retries: 0 } }, "running");
		const { service } = recovering({ enabled: false });
		await startService(service);

		expect(await read(row.id)).toMatchObject({ status: "completed", cutTurnId: TURN, cutCause: "restart" });
		const marks = (await prisma.threadEvent.findMany({ where: { threadId: row.id } }))
			.map((e) => JSON.parse(e.event))
			.filter((e) => e.kind === "run_interrupted");
		expect(marks.map((e) => [e.reason, e.turnId])).toEqual([["restart", TURN]]);

		await expect(service.resumeInterrupted(row.id, "a-later-turn")).rejects.toThrow(
			new FollowUpRefused("That turn is no longer the one to resume. Reload the thread."),
		);
		expect(await read(row.id)).toMatchObject({ status: "completed", cutTurnId: TURN });

		await service.resumeInterrupted(row.id, TURN);
		expect(await read(row.id)).toMatchObject({ status: "pending", cutTurnId: null, cutCause: null });
		const data = await payloadOf(row.id);
		expect(data.turn).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), retries: 0, from: TURN });
		expect(data.resume).toMatchObject({ restore: ask.restore, restart: { attempt: 1, by: "operator" } });

		await expect(service.resumeInterrupted(row.id, TURN)).rejects.toThrow(
			new FollowUpRefused("This turn is already resuming."),
		);
		await stopService(service);
	});

	it("a Resume the user clicked survives a restart with Resume after a restart off (#1334 L3-01)", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-1", cutCause: "restart", error: "Not resumed: x" });
		await job(row.id, { turn: { id: "turn-1", retries: 0 } }, "failed");
		await recovering().service.resumeInterrupted(row.id, "turn-1");

		await boot({ enabled: false });

		expect(await read(row.id)).toMatchObject({ status: "pending", error: null });
	});

	it("a Resume the user clicked a day after the turn's last activity still runs after a restart (#1334 L3-01)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		const restart = { ...auto(1), by: "operator" as const, lastActivityAt: new Date(Date.now() - 46 * 3_600_000).toISOString() };
		await job(row.id, { resume: { ...recoveryOf(1), restart }, turn: { id: "turn-9", retries: 0, from: "turn-8" } }, "pending");

		await boot({ enabled: false });

		expect(await read(row.id)).toMatchObject({ status: "pending", error: null, cutTurnId: null });
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).status).toBe("pending");
	});

	it("a Resume whose cut moved on between its read and its write takes no checkout lease (#1334 L3-01)", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-4", cutCause: "restart", error: "x" });
		await job(row.id, { turn: { id: "turn-4", retries: 0 } }, "failed");
		const { service } = recovering();
		type Internals = {
			recoverable: (id: string) => Promise<{ inv: { cutTurnId: string | null } } | null>;
			borrowedCheckouts: () => Promise<string[]>;
			freeCheckout: () => Promise<void>;
		};
		const internals = service as never as Internals;
		const read0 = internals.recoverable.bind(service);
		// The read saw turn-3 still cut; the row moved on to turn-4 before the write.
		vi.spyOn(internals, "recoverable").mockImplementation(async (id) => {
			const found = await read0(id);
			return found && { ...found, inv: { ...found.inv, cutTurnId: "turn-3" } };
		});
		vi.spyOn(internals, "borrowedCheckouts").mockResolvedValue(["/code/borrowed"]);
		vi.spyOn(internals, "freeCheckout").mockResolvedValue();

		await expect(service.resumeInterrupted(row.id, "turn-3")).rejects.toThrow(
			new FollowUpRefused("That turn is no longer the one to resume. Reload the thread."),
		);
		expect(await prisma.checkoutLease.count({ where: { threadId: row.id } })).toBe(0);
	});

	it("a cut scheduled job re-armed by Resume stays a scheduled job at its own priority, and starts beside another schedule's run (#1334 L3)", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-s", cutCause: "agent_exit", error: "x" });
		await prisma.job.create({
			data: {
				threadId: row.id,
				kind: SCHEDULED_KIND,
				priority: 5,
				payload: JSON.stringify({ threadId: row.id, turn: { id: "turn-s", retries: 0 } }),
				status: "failed",
			},
		});
		const { service } = recovering();

		// Another schedule's run is going.
		const holder = await thread({ status: "running", liveTurn: "answer" });
		await prisma.job.create({
			data: { threadId: holder.id, kind: SCHEDULED_KIND, priority: 5, payload: "{}", status: "running" },
		});

		await service.resumeInterrupted(row.id, "turn-s");

		expect(await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).toMatchObject({
			status: "pending",
			kind: SCHEDULED_KIND,
			priority: 5,
		});
		const store = new PrismaJobStore(prisma.job as never);
		const ours = (j: { threadId: string }) => j.threadId === row.id;
		const later = new Date(Date.now() + 60_000);
		expect((await store.claim("spec", 10, later, ours)).map((j) => j.threadId)).toEqual([row.id]);
	});

	it("an agent exit whose terminal write lands while dispatch stops leaves its turn cut for Resume, and starts no agent (#1334 L3-05)", async () => {
		const { service } = recovering();
		await startService(service);
		const row = await thread({ status: "failed", error: "harness exited early (code=1 signal=null)" });
		const claimedAt = new Date(Date.now() - 60_000);
		const payload = JSON.stringify({ threadId: row.id, turn: { id: "turn-x", retries: 0 } });
		const j = await prisma.job.create({
			data: { threadId: row.id, payload, status: "failed", claimedAt },
		});
		await event(row.id, 0, { kind: "turn_input" }, new Date(claimedAt.getTime() + 1_000));
		type Seam = {
			dispatcher: {
				stop: (ms?: number) => Promise<void>;
				options: { onSettled: (job: unknown, outcome: { outcome: string; error?: string }) => void };
			};
		};
		const { dispatcher } = service as never as Seam;
		await dispatcher.stop(0);

		// What the dispatcher calls once the run's terminal write has committed.
		dispatcher.options.onSettled(
			{ id: j.id, kind: j.kind, threadId: row.id, payload, priority: j.priority, attempts: 1 },
			{ outcome: "failed", error: "harness exited early (code=1 signal=null)" },
		);
		await stopService(service);

		expect(await read(row.id)).toMatchObject({ status: "failed", cutTurnId: "turn-x", cutCause: "agent_exit" });
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).status).toBe("failed");
		await service.resumeInterrupted(row.id, "turn-x");
		expect(await read(row.id)).toMatchObject({ status: "pending", cutTurnId: null });
	});

	it("a continuation a later start refuses leaves its turn cut, so Resume is still offered (#1334 L3-01)", async () => {
		const row = await thread({ status: "pending", liveTurn: "answer", endReason: "interrupted" });
		await job(row.id, { resume: recoveryOf(1), turn: { id: "turn-7", retries: 0 } }, "pending");

		await boot({ enabled: false });

		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted", cutTurnId: "turn-7", cutCause: "restart" });
	});

	it("a stale Resume never continues a later cut of the same turn (#1334 L3-01)", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-5", cutCause: "agent_exit", error: "x" });
		await job(row.id, { turn: { id: "turn-5", retries: 0 } }, "failed");
		const { service } = recovering();
		await service.resumeInterrupted(row.id, "turn-5");
		await expect(service.resumeInterrupted(row.id, "turn-5")).rejects.toThrow(new FollowUpRefused("This turn is already resuming."));
		// The continuation's agent exits again: its turn is cut under the id its job carries.
		const continued = (await payloadOf(row.id)).turn?.id ?? "";
		await prisma.thread.update({ where: { id: row.id }, data: { status: "failed", cutTurnId: continued, cutCause: "agent_exit" } });
		await prisma.job.updateMany({ where: { threadId: row.id }, data: { status: "failed" } });

		await expect(service.resumeInterrupted(row.id, "turn-5")).rejects.toThrow(
			new FollowUpRefused("That turn is no longer the one to resume. Reload the thread."),
		);
		expect(await read(row.id)).toMatchObject({ status: "failed", cutTurnId: continued });
	});

	it("two Resume clicks on one cut turn at once admit one; the other is refused (#1334 L3-01)", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-9", cutCause: "restart", error: "Not resumed: x" });
		await job(row.id, {}, "failed");
		const { service } = recovering();

		const results = await Promise.allSettled([
			service.resumeInterrupted(row.id, "turn-9"),
			service.resumeInterrupted(row.id, "turn-9"),
		]);

		expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(results.flatMap((r) => (r.status === "rejected" ? [(r.reason as Error).message] : []))).toEqual([
			"This turn is already resuming.",
		]);
		expect(await read(row.id)).toMatchObject({ status: "pending", cutTurnId: null });
	});

	it("a new message on a thread with a cut turn supersedes it: a Resume of that turn is refused (#1334 L3-01)", async () => {
		const row = await thread({ status: "completed", cutTurnId: "turn-3", cutCause: "restart" });
		await job(row.id, {}, "succeeded");
		const { service } = recovering();

		expect(await service.resumeThread(row.id, fromPerson("carry on"), "queue")).toBe(true);

		expect(await read(row.id)).toMatchObject({ status: "pending", cutTurnId: null, cutCause: null });
		const data = await payloadOf(row.id);
		expect(data.turn?.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(data.turn?.id).not.toBe("turn-3");
		// The live turn is the new message's, not the cut one: the click is stale, not a duplicate.
		await expect(service.resumeInterrupted(row.id, "turn-3")).rejects.toThrow(
			new FollowUpRefused("That turn is no longer the one to resume. Reload the thread."),
		);
	});

	it("Resume on an interrupted run in a busy plain folder says so, and the run stays interrupted (#1020)", async () => {
		const stamp = Date.now();
		const repo = await prisma.repository.create({
			data: { sourceKind: "folder", fullName: `busy-${stamp}`, url: `/plain-${stamp}/busy`, plain: true },
		});
		const row = await thread({
			status: "failed",
			endReason: "interrupted",
			cutTurnId: "turn-1",
			cutCause: "restart",
			error: "Not resumed: x",
			repositoryId: repo.id,
		});
		await job(row.id, {}, "failed");
		await prisma.thread.create({
			data: { repositoryId: repo.id, status: "running" },
		});
		const { service } = recovering();

		await expect(service.resumeInterrupted(row.id, "turn-1")).rejects.toThrow("A thread is already working in this folder.");
		expect(await read(row.id)).toMatchObject({ status: "failed", endReason: "interrupted" });
	});

	it("Resume on a run with a session but no pid receipt is refused, the same rule boot applies (OBJ-010)", async () => {
		const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-1", cutCause: "restart", error: "Not resumed: x" });
		await job(row.id, {}, "failed");
		const { service } = recovering();
		vi.mocked(service.previousGone).mockRestore();

		await expect(service.resumeInterrupted(row.id, "turn-1")).rejects.toThrow(
			new FollowUpRefused("PrismaLens can't tell whether OpenCode from before the restart has stopped. If it hasn't, both would change the same files and one could undo the other's work. Resume again to go ahead."),
		);
		expect(await read(row.id)).toMatchObject({ status: "failed" });
	});

	describe("a cut turn whose old agent PrismaLens has a doubt about", () => {
		const START = Date.parse("2026-03-01T10:00:00.000Z");
		const at = (ms: number) => vi.setSystemTime(START + ms);
		beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));
		afterEach(() => {
			vi.useRealTimers();
			receipts.setMachine(null);
		});
		const machine = (boot: string | null, host = "pc") => receipts.setMachine(() => ({ host, boot, upSince: Date.now() + 1 }));

		/** A turn of boot `before` cut by a restart, its record then lost or damaged. */
		async function cut(record: "missing" | "damaged" | "alive", before: string | null) {
			machine(before);
			const row = await thread({ status: "failed", endReason: "interrupted", cutTurnId: "turn-1", cutCause: "restart", acpSessionId: "ses_1" });
			await job(row.id, {}, "failed");
			const dir = runDirFor(row.id);
			mkdirSync(dir, { recursive: true });
			receipts.markMachine(dir);
			if (record === "damaged") writeFileSync(join(dir, "harness.pid"), "\0\0\0\0");
			if (record === "alive") receipts.writeReceipt(dir, 4120, START);
			const { service } = recovering();
			if (record === "alive") vi.mocked(service.previousGone).mockResolvedValue(false);
			else vi.mocked(service.previousGone).mockRestore();
			return { row, service };
		}
		type Cut = Awaited<ReturnType<typeof cut>>;
		const press = (service: Cut["service"], id: string) =>
			service.resumeThread(id, fromPerson("go on"), "queue", [], {}, undefined, { pressed: true });
		const WAYS = [
			["Resume", "Resume again to go ahead.", ({ row, service }: Cut) => service.resumeInterrupted(row.id, "turn-1")],
			["a message", "Send again to go ahead.", ({ row, service }: Cut) => press(service, row.id)],
		] as const;
		const doubt = (then: string) =>
			new FollowUpRefused(`PrismaLens can't tell whether OpenCode from before the restart has stopped. If it hasn't, both would change the same files and one could undo the other's work. ${then}`);

		describe.each(WAYS)("%s", (_way, then, go) => {
			it.each(["missing", "damaged"] as const)("goes through at once when the PC restarted, with a %s record", async (record) => {
				const t = await cut(record, "boot-1");
				machine("boot-2");
				await go(t);
				expect((await read(t.row.id)).status).toBe("pending");
			});

			it.each(["missing", "damaged"] as const)("is refused once, then goes through, on the same boot with a %s record", async (record) => {
				const t = await cut(record, "boot-1");
				await expect(go(t)).rejects.toThrow(doubt(then));
				// A double click is not an answer to a sentence nobody has read yet.
				at(500);
				await expect(go(t)).rejects.toThrow(doubt(then));
				expect((await read(t.row.id)).status).toBe("failed");
				at(1_500);
				await go(t);
				expect((await read(t.row.id)).status).toBe("pending");
			});

			it.each([
				["a clock set back a day", "boot-1", () => at(-86_400_000)],
				["a clock set forward a day", "boot-1", () => at(86_400_000)],
				["a boot that can't be read now", "boot-1", () => machine(null)],
				["a boot that couldn't be read then", null, () => machine("boot-2")],
				["a record from another PC", "boot-1", () => machine("boot-2", "laptop")],
			])("%s is not taken for a restart", async (_name, before, change) => {
				const t = await cut("missing", before);
				change();
				await expect(go(t)).rejects.toThrow(doubt(then));
			});

			it("is refused every time while the recorded agent is alive", async () => {
				const t = await cut("alive", "boot-1");
				const refused = /^OpenCode from before the restart may still be running\./;
				await expect(go(t)).rejects.toThrow(refused);
				at(2_000);
				await expect(go(t)).rejects.toThrow(refused);
				at(60_000);
				await expect(go(t)).rejects.toThrow(refused);
				expect((await read(t.row.id)).status).toBe("failed");
			});
		});

		it.each([
			["PrismaLens's own message", fromSystem("wake")],
			["the person's words sent on without a press", fromPerson("the secrets are here")],
		])("%s never goes ahead, and doesn't answer for the person", async (_what, said) => {
			const t = await cut("missing", "boot-1");
			const send = () => t.service.resumeThread(t.row.id, said, "queue");
			await expect(send()).rejects.toThrow(doubt("Send again to go ahead."));
			at(2_000);
			await expect(send()).rejects.toThrow(doubt("Send again to go ahead."));
			at(4_000);
			await expect(press(t.service, t.row.id)).rejects.toThrow(doubt("Send again to go ahead."));
			at(6_000);
			await expect(send()).rejects.toThrow(doubt("Send again to go ahead."));
			await press(t.service, t.row.id);
			expect((await read(t.row.id)).status).toBe("pending");
		});
	});

	it("an interrupted scheduled check re-arms", async () => {
		const row = await prisma.thread.create({
			data: {
				status: "failed",
				endReason: "interrupted",
				cutTurnId: "turn-1",
				cutCause: "restart",
				error: "Not resumed: x",
				harness: "opencode",
				acpSessionId: "ses_1",
				workspace: JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }),
			},
		});
		await prisma.job.create({
			data: { threadId: row.id, payload: JSON.stringify({ threadId: row.id }), status: "failed" },
		});
		const { service } = recovering();

		await service.resumeInterrupted(row.id, "turn-1");

		expect(await read(row.id)).toMatchObject({ status: "pending", endReason: "interrupted", cutTurnId: null });
		expect(await prisma.job.findUniqueOrThrow({ where: { threadId: row.id } })).toMatchObject({
			status: "pending",
		});
	});
});

describe("project, service and no-subject threads (#1020)", () => {
	it("a follow-up on a project thread carries its subject and code, and a live sibling thread never blocks it", async () => {
		const { service } = realDispatch();
		const repo = await prisma.repository.create({
			data: { sourceKind: "folder", fullName: "shop", url: "/code/shop", defaultBranch: "main" },
		});
		const live = await prisma.thread.create({
			data: { repositoryId: repo.id, status: "running" },
		});
		const done = await prisma.thread.create({
			data: {
				repositoryId: repo.id,
				status: "completed",
				harness: "opencode",
				acpSessionId: "ses_1",
				workspace: JSON.stringify({ layout: "unmapped", cwd: "/x", repos: [] }),
			},
		});

		expect(await service.resumeThread(done.id, fromPerson("and the tests?"), "queue")).toBe(true);

		const rearmed = await prisma.job.findUniqueOrThrow({ where: { threadId: done.id } });
		expect(JSON.parse(rearmed.payload)).toMatchObject({
			thread: {
				subject: "project",
				repositoryId: repo.id,
				name: "shop",
				repos: [{ sourceKind: "folder", url: "/code/shop" }],
			},
		});
		expect((await read(live.id)).status).toBe("running");
		await prisma.thread.deleteMany({ where: { repositoryId: repo.id } });
		await prisma.repository.delete({ where: { id: repo.id } });
	});

	it("never hands the agent a legacy project name's credentials", async () => {
		const { service } = realDispatch();
		const secrets = ["hunter2", "tok3n", "innerpw"];
		for (const fullName of [
			"https://bob:hunter2@git.example.com/acme/shop.git",
			"https://git.example.com/acme/shop.git?access_token=tok3n",
			"git.example.com/https://eve:innerpw@other.example/x",
		]) {
			const repo = await prisma.repository.create({
				data: { sourceKind: "url", fullName, url: fullName, defaultBranch: "main" },
			});
			const run = await service.threadRunOf({ repositoryId: repo.id });
			const shown = JSON.stringify({ name: run.name });
			for (const secret of secrets) expect(shown).not.toContain(secret);
			await prisma.repository.delete({ where: { id: repo.id } });
		}
	});

	it("gives a no-subject thread no repositories, and a deleted project's thread is no-subject", async () => {
		const { service } = realDispatch();
		expect(await service.threadRunOf({ repositoryId: null })).toEqual({
			subject: "none",
			repositoryId: null,
			name: null,
			repos: [],
		});
		// A helper's page rides on a no-subject thread; an unknown value is dropped (#1020).
		expect((await service.threadRunOf({ repositoryId: null, helperPlace: "schedules" })).place).toBe("schedules");
		expect(await service.threadRunOf({ repositoryId: null, helperPlace: "elsewhere" })).not.toHaveProperty("place");
		expect((await service.threadRunOf({ repositoryId: "gone" })).subject).toBe("none");
	});
});

describe("DispatchService.abandonUnstarted: an admission that stored no job (#1024)", () => {
	it("fails a pending run that has no job and frees its checkout lease", async () => {
		const { service } = realDispatch();
		const run = await prisma.thread.create({
			data: { status: "pending" },
		});
		await prisma.checkoutLease.create({
			data: { canonicalPath: "/code/abandoned", threadId: run.id },
		});

		await service.abandonUnstarted(run.id, "The thread could not be started.");

		expect(await read(run.id)).toMatchObject({
			status: "failed",
			error: "The thread could not be started.",
		});
		expect(await prisma.checkoutLease.count({ where: { threadId: run.id } })).toBe(0);
	});

	it("keeps both when a job was stored, since it runs or is reconciled at boot", async () => {
		const { service } = realDispatch();
		const run = await thread({ status: "pending", completedAt: null });
		await job(run.id, {}, "pending");
		await prisma.checkoutLease.create({
			data: { canonicalPath: "/code/queued", threadId: run.id },
		});

		await service.abandonUnstarted(run.id, "The thread could not be queued.");

		expect((await read(run.id)).status).toBe("pending");
		expect(await prisma.checkoutLease.count({ where: { threadId: run.id } })).toBe(1);
		await prisma.checkoutLease.deleteMany({ where: { threadId: run.id } });
	});

	it("leaves a run that already ended as it was", async () => {
		const { service } = realDispatch();
		const done = await thread({ completedAt: new Date(restoreDone.completedAt) });

		await service.abandonUnstarted(done.id, "The thread could not be started.");

		expect((await read(done.id)).status).toBe("completed");
	});
});

describe("DispatchService.borrowedCheckouts: a checkout that cannot be read right now (#1024)", () => {
	it("is refused as retryable, not as gone, so a wake tries again", async () => {
		const { service } = realDispatch();
		const lease = await import("./checkout-lease.js");
		const { GitSpawnError } = await import("../../agents/harness/git-spawn.js");
		vi.spyOn(service, "recordedCheckouts").mockResolvedValue(["/code/shop"]);
		vi.spyOn(prisma.repository, "findUnique").mockResolvedValue({ url: "/code/shop" } as never);
		lease.setCheckoutGit(async () =>
			Promise.reject(new GitSpawnError("git rev-parse timed out", null, "", true)),
		);
		try {
			const refused = await service
				.borrowedCheckouts("any-id", "repo-id")
				.catch((e: unknown) => e);
			expect(refused).toBeInstanceOf(FollowUpRefused);
			expect(refused).not.toBeInstanceOf(CheckoutGone);
			// A checkout git says is not a work tree is still gone for good.
			lease.setCheckoutGit(async () =>
				Promise.reject(new GitSpawnError("git rev-parse failed (exit 128)", 128, "", false)),
			);
			await expect(service.borrowedCheckouts("any-id", "repo-id")).rejects.toBeInstanceOf(CheckoutGone);
		} finally {
			lease.setCheckoutGit(null);
			vi.restoreAllMocks();
		}
	});
});

describe("DispatchService agent sessions recordSeen and recordAccepted (#1168)", () => {
	it("recordSeen is monotonic: seq 10 then seq 7 leaves 10", async () => {
		const { ports } = realDispatch();
		const t = await thread({ harness: "opencode", acpSessionId: "ses_1" });

		await ports.recordSeen?.(t.id, {
			harness: "opencode",
			sessionId: "ses_1",
			seq: 10,
			checkpoint: "chk-10",
		});
		await ports.recordSeen?.(t.id, {
			harness: "opencode",
			sessionId: "ses_1",
			seq: 7,
			checkpoint: "chk-7",
		});

		const row = await read(t.id);
		const sessions = agentSessionsOf(row.agentSessions);
		expect(sessions.opencode?.seenSeq).toBe(10);
		expect(sessions.opencode?.receipts).toBe(2);
		expect(sessions.opencode?.checkpoint).toBe("chk-7");
	});

	it("recordSeen for a session id that no longer matches the entry's acpSessionId changes nothing", async () => {
		const { ports } = realDispatch();
		const sessions = JSON.stringify({
			opencode: { acpSessionId: "ses_1", seenSeq: 5, receipts: 1, checkpoint: "chk-5", model: null, effort: null },
		});
		const t = await thread({ harness: "opencode", acpSessionId: "ses_2", agentSessions: sessions });

		await ports.recordSeen?.(t.id, {
			harness: "opencode",
			sessionId: "ses_stale",
			seq: 20,
			checkpoint: "chk-stale",
		});

		const row = await read(t.id);
		const after = agentSessionsOf(row.agentSessions);
		expect(after.opencode?.seenSeq).toBe(5);
		expect(after.opencode?.receipts).toBe(1);
		expect(after.opencode?.acpSessionId).toBe("ses_1");
	});

	it("recordAccepted writes model and effort to row and entry only while harness is current; no-op otherwise", async () => {
		const { ports } = realDispatch();
		const sessions = JSON.stringify({
			opencode: { acpSessionId: "ses_1", seenSeq: 5, receipts: 1, checkpoint: "chk", model: null, effort: null },
			codex: { acpSessionId: "ses_codex", seenSeq: 3, receipts: 1, checkpoint: "chk", model: null, effort: null },
		});
		const t = await thread({
			harness: "opencode",
			acpSessionId: "ses_1",
			model: "initial-model",
			effort: "low",
			agentSessions: sessions,
		});

		// Non-current harness codex: no-op
		await ports.recordAccepted?.(t.id, "codex", { model: "codex-new", effort: "high" });
		const row1 = await read(t.id);
		expect(row1.model).toBe("initial-model");
		expect(row1.effort).toBe("low");
		expect(agentSessionsOf(row1.agentSessions).codex?.model).toBeNull();

		// Current harness opencode: writes to row and entry
		await ports.recordAccepted?.(t.id, "opencode", { model: "opencode-new", effort: "high" });
		const row2 = await read(t.id);
		expect(row2.model).toBe("opencode-new");
		expect(row2.effort).toBe("high");
		expect(agentSessionsOf(row2.agentSessions).opencode?.model).toBe("opencode-new");
		expect(agentSessionsOf(row2.agentSessions).opencode?.effort).toBe("high");
	});

	it("two concurrent edits (for example recordSeen and recordAccepted fired together) both land", async () => {
		const { ports } = realDispatch();
		const sessions = JSON.stringify({
			opencode: { acpSessionId: "ses_1", seenSeq: 5, receipts: 1, checkpoint: "chk-5", model: null, effort: null },
		});
		const t = await thread({
			harness: "opencode",
			acpSessionId: "ses_1",
			agentSessions: sessions,
		});

		await Promise.all([
			ports.recordSeen?.(t.id, {
				harness: "opencode",
				sessionId: "ses_1",
				seq: 15,
				checkpoint: "chk-15",
			}),
			ports.recordAccepted?.(t.id, "opencode", {
				model: "concurrent-model",
				effort: "medium",
			}),
		]);

		const row = await read(t.id);
		expect(row.model).toBe("concurrent-model");
		expect(row.effort).toBe("medium");
		const entry = agentSessionsOf(row.agentSessions).opencode;
		expect(entry?.seenSeq).toBe(15);
		expect(entry?.receipts).toBe(2);
		expect(entry?.checkpoint).toBe("chk-15");
		expect(entry?.model).toBe("concurrent-model");
		expect(entry?.effort).toBe("medium");
	});
});

describe("DispatchService run-settled listeners start after the exit and reopen-cut step (#1334 R4-7)", () => {
	type Settled = (job: unknown, outcome: unknown) => void;
	const job = { id: "job-1", threadId: "inv-1" };
	const outcome = { kind: "completed" };

	function settle(step: "resolve" | "reject") {
		const { service } = realDispatch();
		const log: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const internals = service as unknown as {
			afterAgentExit: () => Promise<void>;
			afterReopenRefused: () => Promise<void>;
			settling: Set<Promise<void>>;
		};
		vi.spyOn(internals, "afterAgentExit").mockImplementation(async () => {
			log.push("exit-start");
			await gate;
			log.push("exit-end");
			if (step === "reject") throw new Error("exit step failed");
		});
		vi.spyOn(internals, "afterReopenRefused").mockImplementation(async () => {
			log.push("cut");
		});
		vi.spyOn(service["logger"], "warn").mockImplementation(() => {});
		service.onRunSettled(async (id) => {
			log.push(`listener:${id}`);
		});
		const onSettled = (service["dispatcher"] as unknown as { options: { onSettled: Settled } }).options
			.onSettled;
		onSettled(job, outcome);
		return { log, release, drained: () => Promise.all([...internals.settling]) };
	}

	it("a listener does not run while the exit and cut step is pending, and runs once the step resolved and cut", async () => {
		const { log, release, drained } = settle("resolve");
		await new Promise((r) => setImmediate(r));
		expect(log).toEqual(["exit-start"]);
		release();
		await drained();
		expect(log).toEqual(["exit-start", "exit-end", "cut", "listener:inv-1"]);
	});

	it("a listener still runs, after the exit step finished, when that step rejected", async () => {
		const { log, release, drained } = settle("reject");
		await new Promise((r) => setImmediate(r));
		expect(log).toEqual(["exit-start"]);
		release();
		await drained();
		expect(log).toEqual(["exit-start", "exit-end", "listener:inv-1"]);
	});
});
