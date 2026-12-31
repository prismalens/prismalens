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

const byDefault = (level: string, harness = "claude-code") =>
	pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness, accessLevels: { [harness]: level } },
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

	// OpenCode's fake needs nothing from the settings row to start; an adapter's opt-in would be lost with it.
	it.each([
		["settings that are not JSON", "{not json"],
		["a level this version doesn't know", JSON.stringify({ harness: "opencode", accessLevels: { opencode: "newer-level" } })],
	])("with %s, a new schedule must name its level, and one already saved keeps it through an edit and its run", async (_what, value) => {
		const own = (over: Partial<ScheduleInput> = {}) => input({ harness: "opencode", ...over });
		await byDefault("full-access", "opencode");
		const made = await pl.api<Schedule>("/schedules", { method: "POST", body: own() });
		expect(made.accessLevel).toBe("full-access");
		const db = await pl.prisma();
		const before = await db.schedule.count();
		const { key, value: good } = await db.setting.findFirstOrThrow({ where: { value: { contains: '"accessLevels"' } } });
		await db.setting.update({ where: { key }, data: { value } });
		try {
			const refused = await pl.fetchAs("POST", "/schedules", own());
			expect([refused.status, ((await refused.json()) as { message: string }).message]).toEqual([
				400,
				"Your default permissions can't be read. Pick a permission level for this schedule.",
			]);
			expect(await db.schedule.count()).toBe(before);

			const chosen = await pl.api<Schedule>("/schedules", { method: "POST", body: own({ accessLevel: "auto-edits" }) });
			expect(chosen.accessLevel).toBe("auto-edits");
			const edited = await pl.api<Schedule>(`/schedules/${made.id}`, {
				method: "PUT",
				body: { revision: made.revision, schedule: own({ name: "Renamed" }) },
			});
			expect([edited.name, edited.accessLevel]).toEqual(["Renamed", "full-access"]);
			expect([await ranAt(made.id), await ranAt(chosen.id)]).toEqual(["full-access", "auto-edits"]);
			// Read last: a write that mended the row would have made the runs prove nothing.
			expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe(value);
		} finally {
			await db.setting.update({ where: { key }, data: { value: good } });
		}
	});
});
