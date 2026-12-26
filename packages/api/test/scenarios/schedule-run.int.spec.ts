// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A schedule's run through the real dispatch: an agent that is not ready, and a folder without git. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Schedule, ScheduleDetail, ScheduleInput, ScheduleTick } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { holdAppLoops } from "./support/scheduled.js";

vi.setConfig({ testTimeout: 30_000 }); // slowest test 9988 ms; 3x, rounded up to the second (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await holdAppLoops();
	await pl.boot();
}, 120_000);
afterEach(() => setFakeCapability("exitOnEveryOpen", false, pl.fakeState));
afterAll(async () => {
	await pl.dispose();
});

const create = (name: string, brief: string, repositoryId: string | null) => {
	const input: ScheduleInput = {
		name,
		repositoryId,
		brief,
		recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" },
		harness: "claude-code",
		model: null,
		effort: null,
		accessLevel: null,
		whenAsks: "decide",
		missedPolicy: "run_once",
		catchUpMinutes: 60,
	};
	return pl.api<Schedule>("/schedules", { method: "POST", body: input });
};

const detail = (id: string) => pl.api<ScheduleDetail>(`/schedules/${id}`);

const ended = (id: string) =>
	eventually(
		() => pl.api<{ status: string }>(threadPath(id)),
		(i) => !["pending", "running"].includes(i.status),
		"the run to end",
		60_000,
	);

/**
 * An agent that exits while opening is tried again in place, and the thread reads failed between
 * tries: only the give-up reason says the run is over.
 */
const gaveUp = (id: string) =>
	eventually(
		() => pl.api<{ status: string; error?: string | null }>(threadPath(id)),
		(i) => i.status === "failed" && !!i.error?.includes("stopped trying"),
		"the run to stop being retried",
		60_000,
	);

const GAVE_UP = {
	status: "failed",
	error: expect.stringMatching(/exited while opening its session 4 times, so PrismaLens stopped trying\.$/),
};

async function due(id: string, at: Date): Promise<void> {
	await (await pl.prisma()).schedule.update({ where: { id }, data: { nextRunAt: at } });
	const { SchedulesService } = await import("../../src/modules/schedules/schedules.service.js");
	await pl.resolve<InstanceType<typeof SchedulesService>>(SchedulesService)!.evaluate(at);
}

describe("A schedule whose agent cannot open a session", () => {
	it("makes the thread and its first message, on a due time and on run now, and the thread ends failed", async () => {
		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		const schedule = await create("Broken agent", "Check the pool", null);

		await due(schedule.id, new Date());
		const [tick] = (await detail(schedule.id)).ticks;
		expect(tick?.outcome).toBe("started");
		const first = tick?.run?.id as string;
		expect(await gaveUp(first)).toMatchObject(GAVE_UP);

		const again = await pl.api<ScheduleTick>(`/schedules/${schedule.id}/run`, { method: "POST" });
		expect(again.outcome).toBe("run_now");
		const second = again.run?.id as string;
		expect(await gaveUp(second)).toMatchObject(GAVE_UP);

		for (const id of [first, second]) {
			const { events } = await pl.api<{ events: { kind: string; text?: string }[] }>(
				`${threadPath(id)}/events?limit=200`,
			);
			// Dispatch may try the opening more than once, logging the message each time.
			const said = events.filter((e) => e.kind === "operator_message").map((e) => e.text);
			expect([...new Set(said)]).toEqual(["Check the pool"]);
		}
	});
});

describe("A schedule whose agent never got the message", () => {
	it("sends it again in the same thread at the next due time, once", async () => {
		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		const schedule = await create("Retry", "Check the queue", null);

		await due(schedule.id, new Date("2026-06-01T09:00:00Z"));
		const [first] = (await detail(schedule.id)).ticks;
		const id = first?.run?.id as string;
		expect(await gaveUp(id)).toMatchObject(GAVE_UP);

		setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
		await due(schedule.id, new Date("2026-06-02T09:00:00Z"));
		expect((await ended(id)).status).toBe("completed");

		const { ticks } = await detail(schedule.id);
		expect(ticks.map((t) => [t.outcome, t.run?.id])).toEqual([
			["started", id],
			["started", id],
		]);
		const prisma = await pl.prisma();
		const threads = await prisma.investigation.findMany({ where: { scheduleId: schedule.id }, select: { id: true } });
		expect(threads).toEqual([{ id }]);
		const { events } = await pl.api<{ events: { kind: string; text?: string; delivered?: boolean }[] }>(
			`${threadPath(id)}/events?limit=200`,
		);
		expect(events.filter((e) => e.kind === "operator_message").map((e) => [e.text, e.delivered])).toEqual([
			...Array.from({ length: 4 }, () => ["Check the queue", false]),
			["Check the queue", true],
		]);
		expect(events.filter((e) => e.kind === "turn_input").length).toBe(1);
	});
});

describe("A schedule on a folder without git", () => {
	it("waits for the folder to be free, keeping its due time, then runs in the folder itself", async () => {
		const folder = join(pl.workspace, "notes");
		mkdirSync(folder);
		writeFileSync(join(folder, "todo.txt"), "draft\n");
		const project = await pl.api<{ id: string }>("/repositories/source", {
			method: "POST",
			body: { source: folder },
		});
		const schedule = await create("Tidy", "Tidy the notes", project.id);
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const person = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId: project.id },
				text: `fake-session:in-place ${hold}: add a note`,
			},
		});
		await eventually(
			async () => existsSync(join(folder, "pl-in-place.txt")),
			Boolean,
			"the person's thread to work in the folder",
			60_000,
		);

		const at = new Date();
		await due(schedule.id, at);
		expect((await detail(schedule.id)).ticks).toEqual([]);
		const prisma = await pl.prisma();
		expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).nextRunAt).toEqual(at);
		await expect(pl.api(`/schedules/${schedule.id}/run`, { method: "POST" })).rejects.toThrow(
			/409.*A thread is already working in this folder\./,
		);

		releaseRun(hold, pl.fakeState);
		await ended(person.investigationId);
		const { SchedulesService } = await import("../../src/modules/schedules/schedules.service.js");
		await pl.resolve<InstanceType<typeof SchedulesService>>(SchedulesService)!.evaluate(at);

		const [tick] = (await detail(schedule.id)).ticks;
		expect([tick?.outcome, tick?.scheduledFor]).toEqual(["started", at.toISOString()]);
		const id = tick?.run?.id as string;
		expect((await ended(id)).status).toBe("completed");
		const row = await prisma.investigation.findUniqueOrThrow({ where: { id } });
		expect(JSON.parse(row.workspace ?? "{}")).toMatchObject({ layout: "folder", cwd: folder });
	});
});

describe("A schedule saved with a runbook path, which is no longer a field", () => {
	it("loads without it, runs its message at its due time unpaused, and keeps the column through an edit", async () => {
		const schedule = await create("On call", "Check the pager", null);
		const prisma = await pl.prisma();
		await prisma.schedule.update({ where: { id: schedule.id }, data: { runbook: "docs/on-call.md" } });
		const column = async () => (await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).runbook;

		const listed = (await pl.api<{ schedules: Schedule[] }>("/schedules")).schedules.find((s) => s.id === schedule.id);
		expect(listed?.name).toBe("On call");
		expect(listed).not.toHaveProperty("runbook");
		expect((await detail(schedule.id)).schedule).not.toHaveProperty("runbook");

		await due(schedule.id, new Date());

		const after = await detail(schedule.id);
		expect(after.ticks.map((t) => t.outcome)).toEqual(["started"]);
		expect([after.schedule.enabled, after.schedule.pausedReason]).toEqual([true, null]);
		const id = after.ticks[0]?.run?.id as string;
		expect((await ended(id)).status).toBe("completed");
		const { events } = await pl.api<{ events: { kind: string; text?: string }[] }>(`${threadPath(id)}/events?limit=200`);
		expect(events.filter((e) => e.kind === "operator_message").map((e) => e.text)).toEqual(["Check the pager"]);

		const { revision, name, repositoryId, brief, recurrence, harness, model, effort, accessLevel, whenAsks, missedPolicy, catchUpMinutes } = after.schedule;
		const edit: ScheduleInput = { name: `${name} edited`, repositoryId, brief, recurrence, harness, model, effort, accessLevel, whenAsks, missedPolicy, catchUpMinutes };
		const saved = await pl.api<Schedule>(`/schedules/${schedule.id}`, { method: "PUT", body: { revision, schedule: edit } });
		expect([saved.name, "runbook" in saved]).toEqual(["On call edited", false]);
		expect(await column()).toBe("docs/on-call.md");
	});
});
