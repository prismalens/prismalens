// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A schedule runs at the permission level its save settled, whatever the default is by then. */
import type { Schedule, ScheduleDetail, ScheduleInput, ScheduleTick } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 90_000);
afterAll(async () => {
	await pl.dispose();
});

const byDefault = (level: string) =>
	pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", accessLevels: { "claude-code": level } },
	});

const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
	name: "Nightly",
	brief: "Look at the last 12 hours",
	recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
	harness: "claude-code",
	model: null,
	effort: null,
	missedPolicy: "run_once",
	catchUpMinutes: 60,
	repositoryId: null,
	accessLevel: null,
	...over,
});

/** Runs it once and answers the level its thread ran at. */
async function ranAt(id: string) {
	const tick = await pl.api<ScheduleTick>(`/schedules/${id}/run`, { method: "POST" });
	const detail = await eventually(
		() => pl.api<ScheduleDetail>(`/schedules/${id}`),
		(d) => d.ticks.some((t) => t.id === tick.id && t.run?.status === "completed"),
		"the scheduled run to complete",
		30_000,
	);
	const run = detail.ticks.find((t) => t.id === tick.id)?.run;
	return (await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: run?.id as string } })).accessLevel;
}

describe("a schedule saved at the default level", () => {
	it.each([
		["supervised", "full-access"],
		["full-access", "supervised"],
	])("saved at %s keeps it when the default becomes %s, through an edit of its name", async (saved, later) => {
		await byDefault(saved);
		const made = await pl.api<Schedule>("/schedules", { method: "POST", body: input() });
		expect(made.accessLevel).toBe(saved);

		await byDefault(later);
		expect(await ranAt(made.id)).toBe(saved);

		const edited = await pl.api<Schedule>(`/schedules/${made.id}`, {
			method: "PUT",
			body: { revision: made.revision, schedule: input({ name: "Renamed" }) },
		});
		expect([edited.name, edited.accessLevel]).toEqual(["Renamed", saved]);
		expect(await ranAt(made.id)).toBe(saved);
	});

	it.each([
		["settings that are not JSON", "{not json"],
		["a level this version doesn't know", JSON.stringify({ harness: "claude-code", accessLevels: { "claude-code": "newer-level" } })],
	])("with %s, a save must name its level, and one already saved keeps running at its own", async (_what, value) => {
		await byDefault("full-access");
		const made = await pl.api<Schedule>("/schedules", { method: "POST", body: input() });
		const db = await pl.prisma();
		const before = await db.schedule.count();
		const { key, value: good } = await db.setting.findFirstOrThrow({ where: { value: { contains: '"accessLevels"' } } });
		await db.setting.update({ where: { key }, data: { value } });
		try {
			const refused = await pl.fetchAs("POST", "/schedules", input());
			expect([refused.status, ((await refused.json()) as { message: string }).message]).toEqual([
				400,
				"Your default permissions can't be read. Pick a permission level for this schedule.",
			]);
			expect(await db.schedule.count()).toBe(before);

			const chosen = await pl.api<Schedule>("/schedules", { method: "POST", body: input({ accessLevel: "auto-edits" }) });
			expect(chosen.accessLevel).toBe("auto-edits");
			const edited = await pl.api<Schedule>(`/schedules/${made.id}`, {
				method: "PUT",
				body: { revision: made.revision, schedule: input({ name: "Renamed" }) },
			});
			expect(edited.accessLevel).toBe("full-access");
			expect(await ranAt(made.id)).toBe("full-access");
		} finally {
			await db.setting.update({ where: { key }, data: { value: good } });
		}
	});
});
