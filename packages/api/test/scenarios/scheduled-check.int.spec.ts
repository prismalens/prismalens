// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Schedule, ScheduleDetail, ScheduleInput, ScheduleTick } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 53_000 }); // slowest test 17601 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const finished = (run?: { status: string } | null) =>
	!!run && !["pending", "running"].includes(run.status);

describe("Walk #979: scheduled checks run end to end", () => {
	it("Given a service with a repository, When host creates a schedule and runs it now, Then the run reaches a terminal status with scheduled triggerType and unattended job", async () => {
		const service = await pl.serviceWithRepo("books");

		const input: ScheduleInput = {
			name: "Books health check",
			serviceId: service.id,
			runbook: null,
			brief: "Check books API health and recent commit log",
			recurrence: {
				type: "cron",
				expr: "0 9 * * 1-5",
				timezone: "UTC",
			},
			harness: "claude-code",
			model: null,
			effort: null,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
			repositoryId: null,
			accessLevel: null,
			report: true,
			whenAsks: "decide",
		};

		const schedule = await pl.api<Schedule>("/schedules", {
			method: "POST",
			body: input,
		});
		expect(schedule.id).toBeDefined();

		const tick = await pl.api<ScheduleTick>(`/schedules/${schedule.id}/run`, {
			method: "POST",
		});
		expect(tick.outcome).toBe("run_now");

		const detail = await eventually(
			() => pl.api<ScheduleDetail>(`/schedules/${schedule.id}`),
			(d) => d.ticks.some((t) => t.outcome === "run_now" && finished(t.run)),
			"the scheduled run to finish",
			30_000,
		);

		const runNowTick = detail.ticks.find((t) => t.outcome === "run_now");
		expect(runNowTick?.run).toBeDefined();
		expect(runNowTick?.run?.status).toBe("completed");

		const runId = runNowTick!.run!.id;
		const investigation = await pl.investigation(runId);
		expect(investigation.triggerType).toBe("scheduled");

		const { prisma } = await import("@prismalens/database");
		const job = await prisma.job.findUnique({ where: { investigationId: runId } });
		expect(job).not.toBeNull();
		const payload = JSON.parse(job!.payload);
		expect(payload.unattended).toBe(true);

		// A report with verified supporting evidence used to promote to an incident; it must now only finish.
		const hasPromotionEvidence = (investigation.report?.hypotheses ?? []).some(
			(h) =>
				(h.status === "confirmed" || h.status === "supported") &&
				h.evidence.some((e) => e.status === "verified" && e.direction === "supports"),
		);
		expect(hasPromotionEvidence).toBe(true);
		expect(investigation.incidentId ?? null).toBeNull();

		const row = await prisma.investigation.findUniqueOrThrow({ where: { id: runId } });
		expect(row.incidentId).toBeNull();
		expect(row.overlay).toBeNull();
		expect(await prisma.incident.count()).toBe(0);
		expect(await prisma.timelineEntry.count()).toBe(0);
		expect(await prisma.recommendation.count({ where: { investigationId: runId } })).toBe(0);
		expect(await pl.incidents()).toEqual([]);
	}, 60_000);

	it("When a second run is triggered while one is live, Then it answers 409 CONFLICT; sequential runs make distinct ticks", async () => {
		const [schedule] = (await pl.api<{ schedules: Schedule[] }>("/schedules")).schedules;
		expect(schedule).toBeDefined();

		await eventually(
			() => pl.api<ScheduleDetail>(`/schedules/${schedule.id}`),
			(d) => d.ticks.every((t) => finished(t.run)),
			"prior runs to reach terminal status",
			30_000,
		);

		const firstTick = await pl.api<ScheduleTick>(`/schedules/${schedule.id}/run`, {
			method: "POST",
		});
		await expect(
			pl.api<ScheduleTick>(`/schedules/${schedule.id}/run`, { method: "POST" }),
		).rejects.toThrow(/409/);

		await eventually(
			() => pl.api<ScheduleDetail>(`/schedules/${schedule.id}`),
			(d) => d.ticks.every((t) => finished(t.run)),
			"first run to reach terminal status",
			30_000,
		);

		const secondTick = await pl.api<ScheduleTick>(`/schedules/${schedule.id}/run`, {
			method: "POST",
		});
		expect(secondTick.id).not.toBe(firstTick.id);
		expect(secondTick.outcome).toBe("run_now");

		const detail = await eventually(
			() => pl.api<ScheduleDetail>(`/schedules/${schedule.id}`),
			(d) => d.ticks.every((t) => finished(t.run)),
			"second run to reach terminal status",
			30_000,
		);
		const runNowTicks = detail.ticks.filter((t) => t.outcome === "run_now");
		expect(runNowTicks.map((t) => t.id)).toEqual(
			expect.arrayContaining([firstTick.id, secondTick.id]),
		);
	}, 60_000);

	it("When a client calls the retired Slack delivery settings or the recommendations API, Then each route answers 404", async () => {
		// A stored row, so a 404 means the route is gone, not that the id is unknown.
		const { prisma } = await import("@prismalens/database");
		const run = await prisma.investigation.create({ data: { kind: "chat", status: "completed" } });
		const { id } = await prisma.recommendation.create({
			data: { investigationId: run.id, title: "Retired route probe" },
		});
		const calls: [string, string, unknown?][] = [
			["GET", "/settings/delivery"],
			["PUT", "/settings/delivery", { slackWebhookUrl: null }],
			["GET", "/recommendations"],
			["GET", "/recommendations/stats"],
			["GET", `/recommendations/${id}`],
			["PATCH", `/recommendations/${id}`, { status: "completed" }],
			["POST", `/recommendations/${id}/complete`, {}],
			["POST", `/recommendations/${id}/dismiss`, {}],
		];
		const statuses: Record<string, number> = {};
		for (const [method, path, body] of calls) {
			const res = await pl.fetchAs(method, path, body);
			await res.text();
			statuses[`${method} ${path}`] = res.status;
		}
		expect(statuses).toEqual({
			"GET /settings/delivery": 404,
			"PUT /settings/delivery": 404,
			"GET /recommendations": 404,
			"GET /recommendations/stats": 404,
			[`GET /recommendations/${id}`]: 404,
			[`PATCH /recommendations/${id}`]: 404,
			[`POST /recommendations/${id}/complete`]: 404,
			[`POST /recommendations/${id}/dismiss`]: 404,
		});
	});
});
