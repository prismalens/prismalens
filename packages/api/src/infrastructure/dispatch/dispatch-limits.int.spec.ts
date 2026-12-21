// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Runs at once, a total and a cap per agent, from Settings to the claim (#1334 L10). */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { resetConfig } from "@prismalens/config";
import { DISPATCH_CONCURRENCY_DEFAULT } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeAgent, loadSession, releaseRun } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { DispatchService } from "./dispatch.service.js";
import { Dispatcher, type JobRunner, type RunOutcome } from "./dispatcher.js";
import { EVENT_BUS, type EventBus } from "./event-bus.js";
import { type ClaimedJob, type JobDelegate, PrismaJobStore } from "./job-store.js";
import { runDirFor } from "./investigation-run.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 7_000 }); // 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();

/** The app's own loop is stopped, so only this test's dispatcher claims. */
beforeAll(async () => {
	await pl.boot();
	await pl.resolve<DispatchService>(DispatchService)!["dispatcher"].stop();
}, 60_000);

afterAll(async () => {
	delete process.env.PRISMALENS_HARNESS;
	delete process.env.PRISMALENS_DISPATCH_CONCURRENCY;
	await pl.dispose();
});

beforeEach(async () => {
	delete process.env.PRISMALENS_HARNESS;
	delete process.env.PRISMALENS_DISPATCH_CONCURRENCY;
	resetConfig();
	const prisma = await pl.prisma();
	await prisma.job.deleteMany();
	await prisma.setting.deleteMany();
	await pl.seedFakeAdapters();
});

it("stores report as the default thread kind", async () => {
	const prisma = await pl.prisma();
	const thread = await prisma.investigation.create({ data: {} });
	expect((await prisma.investigation.findUniqueOrThrow({ where: { id: thread.id } })).kind).toBe("report");
});

interface Concurrency {
	total?: number | null;
	perAgent?: Record<string, number | null>;
}

const patch = (concurrency: Concurrency) =>
	pl.api<{ concurrency?: unknown }>("/settings/harness", { method: "PATCH", body: { concurrency } });

/** Stores a setting past the route, whose 10-writes-a-second limit the whole suite would trip. */
const store = (settings: Parameters<HarnessService["updateSettings"]>[0]) =>
	pl.resolve<HarnessService>(HarnessService)!.updateSettings(settings);

const stored = async () => (await pl.api<{ concurrency?: unknown }>("/settings/harness")).concurrency;

/** A dispatcher over the app's jobs table, bus and limits; its runs end when the test says. */
async function loop(concurrency = 1, opts: { beforeStart?: () => Promise<unknown>; real?: string[] } = {}) {
	const prisma = await pl.prisma();
	const store = new PrismaJobStore(prisma.job as unknown as JobDelegate);
	const dispatch = pl.resolve<DispatchService>(DispatchService)!;
	const started: string[] = [];
	const live = new Map<string, (outcome: RunOutcome) => void>();
	const runner: JobRunner = (job: ClaimedJob, sink) => {
		started.push(job.investigationId);
		// The app's own runner, for a job whose agent the run itself has to pick.
		if (opts.real?.includes(job.investigationId)) return dispatch["dispatcher"]["runner"](job, sink);
		let resolve!: (o: RunOutcome) => void;
		const done = new Promise<RunOutcome>((r) => {
			resolve = r;
		});
		live.set(job.investigationId, resolve);
		return {
			done,
			cancel: () => {},
			message: async () => ({ state: "queued" }) as never,
			answerAsk: () => ({ outcome: "approved" }),
			subagent: async () => ({ state: "cancelled" }) as never,
			queue: async () => ({ state: "removed" }) as never,
			kill: () => {
				sink.onStreamDone();
				resolve({ outcome: "cancelled" });
			},
		} as never;
	};
	const dispatcher = new Dispatcher(store, pl.resolve<EventBus>(EVENT_BUS)!, runner, {
		concurrency,
		beforeStart: async () => void (await opts.beforeStart?.()),
		limits: () => dispatch.dispatchLimits(),
	});
	const add = async (name: string, harness?: string, kind = "thread-run", priority = 3) => {
		await store.enqueue({
			investigationId: name,
			incidentId: null,
			kind,
			priority,
			payload: JSON.stringify({ threadId: name, incidentId: randomUUID(), ...(harness ? { harness } : {}) }),
		});
	};
	const queue = async (names: string[], harness?: string, kind?: string) => {
		for (const name of names) await add(name, harness, kind);
	};
	const finish = (name: string) => live.get(name)!({ outcome: "succeeded" });
	const pending = async () => (await prisma.job.count({ where: { status: "pending" } }));
	/** A follow-up job as admission stores it: no top-level `harness`, only `resume`. */
	const followUp = async (investigationId: string, to?: { harness: string }) => {
		await store.enqueue({
			investigationId,
			incidentId: null,
			priority: 3,
			payload: JSON.stringify({
				threadId: investigationId,
				incidentId: null,
				resume: {
					text: "still there?",
					mode: "queue",
					restore: { status: "completed", completedAt: null, error: null },
					...(to ? { to } : {}),
				},
			}),
		});
	};
	return { dispatcher, started, queue, followUp, finish, pending };
}

/** A finished chat thread on `harness`, to send a follow-up to. */
async function finishedThread(harness: string) {
	const id = randomUUID();
	await (await pl.prisma()).investigation.create({
		data: {
			id,
			kind: "chat",
			status: "completed",
			harness,
			title: "follow-up",
			lastTurnOutcome: "answered",
			workspace: JSON.stringify({ layout: "unmapped", cwd: runDirFor(id), repos: [] }),
		},
	});
	return id;
}

let incidentNo = 0;

/** A pending investigation queued as an alert starts one: its job names no agent. */
async function alertRun(title: string) {
	const id = randomUUID();
	const prisma = await pl.prisma();
	const incident = await prisma.incident.create({ data: { number: ++incidentNo, title } });
	await prisma.investigation.create({
		data: { id, incidentId: incident.id, kind: "chat", status: "pending", title },
	});
	await pl.resolve<DispatchService>(DispatchService)!.addInvestigationJob({
		incidentId: incident.id,
		threadId: id,
		origin: { kind: "system" },
		startedBy: "alert",
		// The fake agent holds the turn until a release names text in its prompt.
		kind: "chat",
		chat: { text: title },
	});
	const job = await prisma.job.findUniqueOrThrow({ where: { investigationId: id } });
	const payload = JSON.parse(job.payload) as Record<string, unknown>;
	expect(payload.harness).toBeUndefined();
	expect(payload.threadId).toBe(id);
	expect(payload).not.toHaveProperty("investigationId");
	return id;
}

const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}`);

describe("runs at once (#1334 L10)", () => {
	it("with default settings and 6 pending jobs, exactly 5 run at once, and a finished run lets the sixth start", async () => {
		const l = await loop();
		await l.queue(names("job", 6), "claude-code");

		await l.dispatcher.tick();
		await l.dispatcher.tick();
		expect(l.started).toEqual(["job-1", "job-2", "job-3", "job-4", "job-5"]);
		expect(l.dispatcher.running).toBe(5);
		expect(await l.pending()).toBe(1);

		l.finish("job-1");
		await vi.waitFor(() => expect(l.started).toEqual(["job-1", "job-2", "job-3", "job-4", "job-5", "job-6"]));
		expect(l.dispatcher.running).toBe(5);
		await l.dispatcher.stop();
	});

	it("PATCH /settings/harness stores the total and per-agent caps, merges per agent, and null resets or removes", async () => {
		expect(await stored()).toBeUndefined();

		expect((await patch({ total: 8, perAgent: { "claude-code": 2 } })).concurrency).toEqual({
			total: 8,
			perAgent: { "claude-code": 2 },
		});
		await patch({ perAgent: { codex: 3 } });
		expect(await stored()).toEqual({ total: 8, perAgent: { "claude-code": 2, codex: 3 } });
		await patch({ perAgent: { "claude-code": null } });
		expect(await stored()).toEqual({ total: 8, perAgent: { codex: 3 } });
		await patch({ total: null });
		expect(await stored()).toEqual({ perAgent: { codex: 3 } });
		await expect(patch({ total: 101 })).rejects.toThrow(/→ 400/);
		await expect(patch({ perAgent: { codex: 0 } })).rejects.toThrow(/→ 400/);
		expect(await stored()).toEqual({ perAgent: { codex: 3 } });
	});

	it("the stored total is the cap, and PRISMALENS_DISPATCH_CONCURRENCY wins over it when set", async () => {
		await store({ concurrency: { total: 2 } });
		const fromSetting = await loop();
		await fromSetting.queue(names("set", 4), "codex");
		await fromSetting.dispatcher.tick();
		expect(fromSetting.started).toEqual(["set-1", "set-2"]);
		await fromSetting.dispatcher.stop();

		await (await pl.prisma()).job.deleteMany();
		process.env.PRISMALENS_DISPATCH_CONCURRENCY = "3";
		resetConfig();
		const fromEnv = await loop();
		await fromEnv.queue(names("env", 4), "codex");
		await fromEnv.dispatcher.tick();
		expect(fromEnv.started).toEqual(["env-1", "env-2", "env-3"]);
		await fromEnv.dispatcher.stop();
	});

	it("with claude-code capped at 2, one pass starts 2 claude and 2 codex jobs from behind 4 claude ones, and a finished claude run frees only its agent's slot", async () => {
		await store({ concurrency: { perAgent: { "claude-code": 2 } } });
		const l = await loop();
		await l.queue(names("claude", 4), "claude-code");
		await l.queue(names("codex", 2), "codex");

		await l.dispatcher.tick();
		expect(l.started).toEqual(["claude-1", "claude-2", "codex-1", "codex-2"]);
		expect(await l.pending()).toBe(2);

		l.finish("claude-1");
		await vi.waitFor(() =>
			expect(l.started).toEqual(["claude-1", "claude-2", "codex-1", "codex-2", "claude-3"]),
		);
		await l.dispatcher.tick();
		expect(l.started).toHaveLength(5);
		expect(await l.pending()).toBe(1);
		await l.dispatcher.stop();
	});

	it("more than 50 capped jobs ahead in the queue do not hide the jobs behind them", async () => {
		await store({ concurrency: { perAgent: { "claude-code": 1 } } });
		const l = await loop();
		await l.queue(names("claude", 70), "claude-code");
		await l.queue(names("codex", 2), "codex");

		await l.dispatcher.tick();

		expect(l.started).toEqual(["claude-1", "codex-1", "codex-2"]);
		await l.dispatcher.stop();
	}, 15_000);

	it("a capped pass whose jobs all name their agent never resolves the default agent, and one that names none resolves it once", async () => {
		await store({ harness: "claude-code" });
		await store({ concurrency: { perAgent: { "claude-code": 1 } } });
		const resolve = vi.spyOn(pl.resolve<HarnessService>(HarnessService)!, "resolveSelection");
		try {
			const named = await loop();
			await named.queue(names("claude", 2), "claude-code");
			await named.queue(names("codex", 2), "codex");
			await named.dispatcher.tick();
			expect(named.started).toEqual(["claude-1", "codex-1", "codex-2"]);
			expect(resolve).toHaveBeenCalledTimes(0);
			await named.dispatcher.stop();

			await (await pl.prisma()).job.deleteMany();
			const unnamed = await loop();
			await unnamed.queue(names("unnamed", 3));
			await unnamed.dispatcher.tick();
			expect(unnamed.started).toEqual(["unnamed-1"]);
			expect(resolve).toHaveBeenCalledTimes(1);
			await unnamed.dispatcher.stop();
		} finally {
			resolve.mockRestore();
		}
	});

	it("a job that names no agent counts against the default agent's cap", async () => {
		await store({ harness: "codex" });
		await store({ concurrency: { perAgent: { codex: 1 } } });
		const l = await loop();
		await l.queue(names("unnamed", 2));
		await l.queue(["named"], "claude-code");

		await l.dispatcher.tick();

		expect(l.started).toEqual(["unnamed-1", "named"]);
		await l.dispatcher.stop();
	});

	it("a run that names no agent starts on the agent it was counted against, though the default changes before it starts", async () => {
		await store({ harness: "claude-code" });
		await store({ concurrency: { perAgent: { codex: 1 } } });
		// Where it would land on codex it must be able to run there, and CI has no Codex.
		installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["codex-acp", "codex"], stateDir: pl.fakeState });
		const real: string[] = [];
		let next: "codex" | null = null;
		const l = await loop(5, {
			real,
			beforeStart: async () => {
				if (next) await store({ harness: next });
			},
		});
		await l.queue(["live-codex"], "codex");
		await l.dispatcher.tick();

		const prisma = await pl.prisma();
		const id = await alertRun("unnamed");
		real.push(id);
		next = "codex";
		await l.dispatcher.tick();
		const settled = () => prisma.job.findUniqueOrThrow({ where: { investigationId: id } });
		await vi.waitFor(async () => expect((await settled()).status).toMatch(/^(succeeded|failed|cancelled)$/), {
			timeout: 15_000,
			interval: 100,
		});

		expect((await pl.resolve<HarnessService>(HarnessService)!.getSettings()).harness).toBe("codex");
		expect(l.started).toEqual(["live-codex", id]);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id } })).harness).toBe("claude-code");
		expect((await settled()).status).toBe("succeeded");
		await l.dispatcher.stop();
	}, 25_000);

	it("with no per-agent caps, an unnamed run starts on the default read at start and a cap set while it is live counts it there", async () => {
		await store({ harness: "claude-code" });
		// Codex's own modes, which the run asks for, and a turn held until released; CI has no Codex.
		const held = join(pl.workspace, "held-codex.json");
		const turn = [{ waitForRelease: true }, ...loadSession("success").turns![0]!];
		writeFileSync(held, JSON.stringify({ ...loadSession("codex"), turns: [turn] }));
		installFakeAgent(join(pl.workspace, "harness-bin"), {
			binaries: ["codex-acp", "codex"],
			session: held,
			stateDir: pl.fakeState,
		});
		const real: string[] = [];
		let next: "codex" | null = "codex";
		const l = await loop(5, {
			real,
			beforeStart: async () => {
				if (next) await store({ harness: next });
			},
		});
		const prisma = await pl.prisma();
		const title = "uncapped unnamed run";
		const id = await alertRun(title);
		real.push(id);
		expect((await pl.resolve<HarnessService>(HarnessService)!.getSettings()).harness).toBe("claude-code");

		try {
			await l.dispatcher.tick();
			await vi.waitFor(
				async () => expect((await prisma.investigation.findUniqueOrThrow({ where: { id } })).harness).toBe("codex"),
				{ timeout: 15_000, interval: 100 },
			);

			next = null;
			await store({ concurrency: { perAgent: { codex: 1 } } });
			await l.queue(["named"], "codex");
			await l.dispatcher.tick();
			expect(l.started).toEqual([id]);
			expect(l.dispatcher.running).toBe(1);
			expect(await l.pending()).toBe(1);

			releaseRun(title, pl.fakeState);
			await vi.waitFor(() => expect(l.started).toEqual([id, "named"]), { timeout: 15_000, interval: 100 });
			expect((await prisma.job.findUniqueOrThrow({ where: { investigationId: id } })).status).toBe("succeeded");
		} finally {
			await l.dispatcher.stop();
		}
	}, 25_000);

	it("PRISMALENS_HARNESS decides every job's agent, whatever the job names", async () => {
		await store({ concurrency: { perAgent: { "claude-code": 1 } } });
		process.env.PRISMALENS_HARNESS = "claude-code";
		const l = await loop();
		await l.queue(names("codex", 3), "codex");

		await l.dispatcher.tick();

		expect(l.started).toEqual(["codex-1"]);
		await l.dispatcher.stop();
	});

	it("one scheduled run at a time still holds under per-agent caps", async () => {
		await store({ concurrency: { perAgent: { "claude-code": 3 } } });
		const l = await loop();
		await l.queue(names("check", 3), "claude-code", "scheduled");
		await l.queue(["alert"], "claude-code");

		await l.dispatcher.tick();
		await l.dispatcher.tick();

		expect(l.started).toEqual(["check-1", "alert"]);
		await l.dispatcher.stop();
	});

	it("a per-agent cap set while that agent's runs are live counts them", async () => {
		const l = await loop();
		await l.queue(names("early", 2), "claude-code");
		await l.dispatcher.tick();
		expect(l.started).toEqual(["early-1", "early-2"]);

		await store({ concurrency: { perAgent: { "claude-code": 2 } } });
		await l.queue(["late"], "claude-code");
		await l.dispatcher.tick();

		expect(l.started).toEqual(["early-1", "early-2"]);
		await l.dispatcher.stop();
	});

	it("a follow-up sent to a codex thread counts against codex's cap, not the default agent's, while it waits and while it runs", async () => {
		await store({ harness: "claude-code" });
		await store({ concurrency: { perAgent: { codex: 1 } } });
		// The messages route refuses an agent that is not on this machine, and CI has no Codex.
		installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["codex-acp", "codex"] });
		const thread = await finishedThread("codex");
		const l = await loop(5);
		await l.queue(["live-codex"], "codex");
		await l.dispatcher.tick();

		await pl.api(`${threadPath(thread)}/messages`, { method: "POST", body: { text: "still there?", mode: "queue" } });
		const job = await (await pl.prisma()).job.findUniqueOrThrow({ where: { investigationId: thread } });
		const payload = JSON.parse(job.payload) as { harness?: string; resume?: { to?: { harness?: string } } };
		expect([payload.harness, payload.resume?.to?.harness]).toEqual([undefined, "codex"]);
		await l.dispatcher.tick();
		expect(l.started).toEqual(["live-codex"]);

		l.finish("live-codex");
		await vi.waitFor(() => expect(l.started).toEqual(["live-codex", thread]));
		await l.queue(["later-codex"], "codex");
		await l.dispatcher.tick();
		expect(l.started).toEqual(["live-codex", thread]);
		await l.dispatcher.stop();
	});

	it("a resume that names no agent counts against its thread's agent", async () => {
		await store({ harness: "claude-code" });
		await store({ concurrency: { perAgent: { codex: 1 } } });
		const thread = await finishedThread("codex");
		const l = await loop(5);
		await l.queue(["live-codex"], "codex");
		await l.dispatcher.tick();

		await l.followUp(thread);
		await l.dispatcher.tick();

		expect(l.started).toEqual(["live-codex"]);
		await l.dispatcher.stop();
	});

	it("a failed thread-agent read defers claims until the configured limits can be applied", async () => {
		await store({ concurrency: { total: 2, perAgent: { codex: 1 } } });
		const l = await loop(DISPATCH_CONCURRENCY_DEFAULT);
		await l.queue(["codex-1", "codex-2"], "codex");
		await l.queue(["claude-1", "claude-2"], "claude-code");
		const investigation = (await pl.prisma()).investigation;
		const findMany = investigation.findMany.bind(investigation);
		const failed: unknown[] = [];
		// The app's background sweeps read investigations too, so only the thread-agent read fails.
		const read = vi.spyOn(investigation, "findMany").mockImplementation(((args: { select?: object }) => {
			if (failed.length || !isDeepStrictEqual(args?.select, { id: true, harness: true })) return findMany(args as never);
			failed.push(args);
			return Promise.reject(new Error("thread agents unreadable"));
		}) as never);

		try {
			await l.dispatcher.tick();
			expect(failed).toHaveLength(1);
			expect(l.started).toEqual([]);
			expect(await l.pending()).toBe(4);
			await l.dispatcher.tick();
			expect(l.started).toEqual(["codex-1", "claude-1"]);
			expect(await l.pending()).toBe(2);
		} finally {
			read.mockRestore();
			await l.dispatcher.stop();
		}
	});

	it("a pass whose harness settings cannot be read still starts only PRISMALENS_DISPATCH_CONCURRENCY jobs", async () => {
		process.env.PRISMALENS_DISPATCH_CONCURRENCY = "2";
		resetConfig();
		// Production's fallback cap, so an unreadable pass behaves as the app's loop does.
		const l = await loop(DISPATCH_CONCURRENCY_DEFAULT);
		await l.queue(names("env", 5), "codex");
		const unreadable = vi
			.spyOn(pl.resolve<HarnessService>(HarnessService)!, "getSettings")
			.mockRejectedValue(new Error("settings unreadable"));

		await l.dispatcher.tick();
		const read = unreadable.mock.calls.length;
		unreadable.mockRestore();

		expect(read).toBeGreaterThan(0);
		expect(l.started).toEqual(["env-1", "env-2"]);
		await l.dispatcher.stop();
	});
});
