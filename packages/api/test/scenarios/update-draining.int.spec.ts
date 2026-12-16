// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Schedule, ScheduleInput, ScheduleTick } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 74_000 }); // slowest test 24628 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const ended = (r: Investigation) => !["pending", "running"].includes(r.status);

describe("Walk #724: work that arrives during an update install waits for the restart", () => {
	it("Given admission drained, When a chat and a plain schedule arrive, Then each queues and starts after the restart", async () => {
		(await pl.admission()).drain();

		const chatId = await pl.startChat("Check books fake-session:success");
		const input: ScheduleInput = {
			name: "Books check",
			serviceId: null,
			runbook: null,
			brief: "Check books fake-session:success",
			recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
			harness: "claude-code",
			model: null,
			effort: null,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
			repositoryId: null,
			accessLevel: null,
			report: false,
			whenAsks: "decide",
		};
		const schedule = await pl.api<Schedule>("/schedules", { method: "POST", body: input });
		const tick = await pl.api<ScheduleTick>(`/schedules/${schedule.id}/run`, { method: "POST" });
		expect(tick.outcome).toBe("run_now");
		const scheduledRun = tick.run as Investigation;

		await pl.tick();
		const ids = [chatId, scheduledRun.id];
		const statuses = async () => (await Promise.all(ids.map((id) => pl.investigation(id)))).map((r) => r.status);
		expect(await statuses()).toEqual(["pending", "pending"]);

		// The restart: a new process boots with admission open and claims what queued.
		await pl.stop();
		await pl.boot();
		for (const id of ids)
			await eventually(() => pl.investigation(id), ended, `run ${id} after the restart`, 60_000);
		expect(await statuses()).toEqual(["completed", "completed"]);
	}, 180_000);

	it("Given admission restored after an abort, Then queued work starts without a restart", async () => {
		const admission = await pl.admission();
		admission.drain();
		const chatId = await pl.startChat("Check search fake-session:success");
		await pl.tick();
		expect((await pl.investigation(chatId)).status).toBe("pending");
		admission.restore();
		const done = await eventually(() => pl.investigation(chatId), ended, "the run after admission is restored", 60_000);
		expect(done.status).toBe("completed");
	}, 120_000);
});

describe("Report runs during an update install", () => {
	it("Given admission drained, When a scheduled report and a manual investigation arrive, Then each queues and starts after the restart", async () => {
		(await pl.admission()).drain();
		const reportId = await pl.scheduledRun("Carts", "Check carts fake-session:success", { report: true });
		const quiet = await pl.storedAlertCase("ledger", "Ledger is slow");
		expect(await pl.investigations(quiet.id)).toHaveLength(0);
		const { investigationId } = await pl.api<{ investigationId: string }>(`/incidents/${quiet.id}/investigate`, {
			method: "POST",
			body: { brief: "fake-session:success" },
		});

		await pl.tick();
		const ids = [reportId, investigationId];
		const statuses = async () => (await Promise.all(ids.map((id) => pl.investigation(id)))).map((r) => r.status);
		expect(await statuses()).toEqual(["pending", "pending"]);

		await pl.stop();
		await pl.boot();
		for (const id of ids)
			await eventually(() => pl.investigation(id), ended, `run ${id} after the restart`, 60_000);
		expect(await statuses()).toEqual(["completed", "completed"]);
	}, 180_000);
});
