// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CronService } from "../../src/modules/cron/cron.service.js";
import type { SessionLifecycleService } from "../../src/modules/wakes/session-lifecycle.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 1121 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

describe("Cron job fire scenario (#1024 surface F)", () => {
	it("a cron job on a finished thread fires and resumes it with text starting Scheduled: <name>", async () => {
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");

		const prisma = await pl.prisma();
		const now = new Date();
		const promptText = "Inspect memory usage and error rates";
		const jobName = "nightly check";

		// Create finished thread
		const thread = await prisma.investigation.create({
			data: {
				kind: "chat",
				status: "completed",
				harness: "claude-code",
				title: "Finished cron thread",
				lastTurnOutcome: "answered",
				workspace: JSON.stringify({
					layout: "single",
					cwd: pl.workspace,
					repos: [],
				}),
			},
		});

		// Create a due cron job on the finished thread
		const cronJob = await prisma.cronJob.create({
			data: {
				investigationId: thread.id,
				name: jobName,
				schedule: "0 0 * * *",
				prompt: promptText,
				recurring: true,
				nextAt: now,
			},
		});

		// 1. Cron tick picks up the due job and schedules the cron wake
		const cronService = pl.resolve<CronService>(CronService)!;
		await cronService.tick(now);

		const scheduledWake = await prisma.threadWake.findFirst({
			where: { investigationId: thread.id, kind: "cron", state: "pending" },
		});
		expect(scheduledWake).not.toBeNull();
		const expectedFireText = `Scheduled: ${jobName}\n${promptText}`;
		expect(scheduledWake?.reason).toBe(expectedFireText);

		// 2. Session lifecycle fires the wake and resumes the finished thread
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		await lifecycle.process(now);

		// Wake marked done
		const wakeAfter = await prisma.threadWake.findUnique({ where: { id: scheduledWake!.id } });
		expect(wakeAfter?.state).toBe("done");

		// Thread resumed with the prompt text and completes
		await eventually(
			() => pl.api<{ status: string }>(`${threadPath(thread.id)}`),
			(i) => i.status === "completed",
			"the resumed cron turn to finish",
			30_000,
		);

		// Delivered text starts with Scheduled: <name>
		const events = await prisma.investigationEvent.findMany({
			where: { investigationId: thread.id },
			orderBy: { seq: "asc" },
		});
		const msgEvent = events.find((e) => e.event.includes('"kind":"operator_message"'));
		expect(msgEvent).toBeDefined();
		const parsedEvent = JSON.parse(msgEvent?.event ?? "{}") as { text?: string };
		expect(parsedEvent.text?.startsWith(`Scheduled: ${jobName}`)).toBe(true);
		expect(parsedEvent.text).toBe(expectedFireText);
	}, 90_000);
});

describe("Cron job limit", () => {
	it("of two creates at one below the limit, one is made and the other refused", async () => {
		const prisma = await pl.prisma();
		const before = await prisma.setting.findUnique({ where: { key: "threads.list" } });
		const value = JSON.stringify({ settleAfterDays: 3, cron: { jobs: 2 } });
		await prisma.setting.upsert({ where: { key: "threads.list" }, create: { key: "threads.list", value }, update: { value } });
		try {
			const { id } = await prisma.investigation.create({
				data: { kind: "chat", status: "completed", harness: "claude-code", title: "Cron limit thread", lastTurnOutcome: "answered" },
			});
			const call = await toolClient(pl, id);
			const create = (name: string) => call("pl_cron_create", { name, schedule: "0 0 * * *", prompt: "Check memory", recurring: true });
			expect((await create("first")).isError).toBe(false);
			const answers = await Promise.all([create("second"), create("third")]);
			expect(answers.filter((x) => !x.isError)).toHaveLength(1);
			expect(answers.filter((x) => x.isError).map((x) => x.value)).toEqual([
				{ error: "limit_reached", message: "This thread already has 2 cron jobs, its limit.", next: "Delete one with `pl_cron_delete`." },
			]);
			const made = answers[0]?.isError ? "third" : "second";
			expect(answers.find((x) => !x.isError)?.value.name).toBe(made);
			const jobs = await prisma.cronJob.findMany({
				where: { investigationId: id },
				orderBy: { name: "asc" },
				select: { name: true, schedule: true, prompt: true, recurring: true },
			});
			const sent = { schedule: "0 0 * * *", prompt: "Check memory", recurring: true };
			expect(jobs).toEqual([{ name: "first", ...sent }, { name: made, ...sent }]);
		} finally {
			if (before) await prisma.setting.update({ where: { key: "threads.list" }, data: { value: before.value } });
			else await prisma.setting.delete({ where: { key: "threads.list" } });
		}
	});
});
