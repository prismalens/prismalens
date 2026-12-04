// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Runs at once, a total and a cap per agent, from Settings to the claim (#1334 L10). */
import { randomUUID } from "node:crypto";
import { resetConfig } from "@prismalens/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { DispatchService } from "./dispatch.service.js";
import { Dispatcher, type JobRunner, type RunOutcome } from "./dispatcher.js";
import { InProcessEventBus } from "./event-bus.js";
import { type ClaimedJob, type JobDelegate, PrismaJobStore } from "./job-store.js";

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

/** A dispatcher over the app's jobs table and the app's own limits; its runs end when the test says. */
async function loop() {
	const prisma = await pl.prisma();
	const store = new PrismaJobStore(prisma.job as unknown as JobDelegate);
	const dispatch = pl.resolve<DispatchService>(DispatchService)!;
	const started: string[] = [];
	const live = new Map<string, (outcome: RunOutcome) => void>();
	const runner: JobRunner = (job: ClaimedJob, sink) => {
		started.push(job.investigationId);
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
	const dispatcher = new Dispatcher(store, new InProcessEventBus(), runner, {
		concurrency: 1,
		limits: () => dispatch.dispatchLimits(),
	});
	const add = async (name: string, harness?: string, kind = "investigation", priority = 3) => {
		await store.enqueue({
			investigationId: name,
			incidentId: null,
			kind,
			priority,
			payload: JSON.stringify({ investigationId: name, incidentId: randomUUID(), ...(harness ? { harness } : {}) }),
		});
	};
	const queue = async (names: string[], harness?: string, kind?: string) => {
		for (const name of names) await add(name, harness, kind);
	};
	const finish = (name: string) => live.get(name)!({ outcome: "succeeded" });
	const pending = async () => (await prisma.job.count({ where: { status: "pending" } }));
	return { dispatcher, started, queue, finish, pending };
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
});
