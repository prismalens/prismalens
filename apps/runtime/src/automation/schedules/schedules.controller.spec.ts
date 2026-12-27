// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { decide, type Gap } from "./decide.js";
import type { Recurrence } from "./recurrence.js";
import { SchedulesController } from "./schedules.controller.js";
import type { SchedulesService } from "./schedules.service.js";

type Handler = (args: { input: unknown; context: { request: unknown } }) => Promise<unknown>;

const device = (scopes: string[]) => ({
	operator: { device: { id: "dev-1", scopes } },
});
const PHONE = device(["threads:read", "threads:operate"]);
const VIEWER = device(["threads:read"]);

function handlers(service: Partial<SchedulesService>) {
	const routes = new SchedulesController(service as SchedulesService).routes() as unknown as Record<
		string,
		{ "~orpc": { handler: Handler } }
	>;
	return (name: string) => routes[name]?.["~orpc"].handler as Handler;
}

describe("schedule writes need a device that may start threads (#979)", () => {
	const writes = {
		create: {},
		update: { id: "s", revision: 1, schedule: {} },
		setEnabled: { id: "s", enabled: false },
		runNow: { id: "s" },
		remove: { id: "s" },
		restore: { undo: "u" },
	};
	const spies = () => ({
		create: vi.fn(async () => ({})),
		update: vi.fn(async () => ({})),
		setEnabled: vi.fn(async () => ({})),
		runNow: vi.fn(async () => ({})),
		remove: vi.fn(async () => ({})),
		restore: vi.fn(async () => ({})),
	});

	it.each(Object.entries(writes))("refuses %s from a device that may only view and answer, and changes nothing", async (name, input) => {
		const service = spies();
		await expect(handlers(service as never)(name)({ input, context: { request: VIEWER } })).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "This device can view schedules, not change them.",
		});
		for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
	});

	it.each(Object.entries(writes))("lets a paired device with the operate scope %s", async (name, input) => {
		const service = spies();
		await handlers(service as never)(name)({ input, context: { request: PHONE } });
		expect(service[name as keyof typeof service]).toHaveBeenCalledTimes(1);
	});

	it("records the writing device", async () => {
		const service = spies();
		await handlers(service as never)("setEnabled")({ input: writes.setEnabled, context: { request: PHONE } });
		expect(service.setEnabled).toHaveBeenCalledWith("s", false, "dev-1");
	});

	it("lets every device read, and tells it whether it can edit", async () => {
		const service = {
			list: vi.fn(async () => ({ schedules: [], inThreads: [] })),
			get: vi.fn(async () => ({})),
		};
		const h = handlers(service as never);
		const read = async (name: string, request: unknown) =>
			((await h(name)({ input: { id: "s" }, context: { request } })) as { canEdit: boolean }).canEdit;
		expect([await read("list", VIEWER), await read("list", PHONE)]).toEqual([false, true]);
		await expect(h("list")({ input: {}, context: { request: PHONE } })).resolves.toStrictEqual({
			canEdit: true,
			schedules: [],
			inThreads: [],
		});
		expect([await read("get", VIEWER), await read("get", PHONE)]).toEqual([false, true]);
	});
});

const daily9: Recurrence = { type: "cron", expr: "0 9 * * *", timezone: "UTC" };
const slot = new Date("2026-06-01T09:00:00Z");
const min = (n: number) => n * 60_000;
const after = (ms: number) => new Date(slot.getTime() + ms);
const noGap = (): Gap | null => null;

function state(over: Partial<Parameters<typeof decide>[0]> = {}) {
	return {
		recurrence: daily9,
		nextRunAt: slot,
		missedPolicy: "run_once" as const,
		catchUpMinutes: 360,
		repositoryId: null,
		accessLevel: null,
		...over,
	};
}

describe("decide (#979)", () => {
	it("does nothing before the slot", () => {
		expect(decide(state(), after(-1), noGap)).toBeNull();
	});

	it("starts on time, with no start deadline", () => {
		expect(decide(state(), after(5_000), noGap)).toEqual({
			slot,
			outcome: "started",
			gap: null,
			missedCount: 0,
			missedOverflow: false,
			next: new Date("2026-06-02T09:00:00Z"),
		});
	});

	it("runs once after a sleep that spanned three slots, and says it slept", () => {
		const slept: Gap = { kind: "asleep", from: new Date("2026-05-30T08:00:00Z"), to: after(min(90)) };
		const d = decide(
			state({ nextRunAt: new Date("2026-05-30T09:00:00Z") }),
			after(min(92)),
			() => slept,
		);
		expect(d).toMatchObject({ outcome: "late_started", gap: "asleep", missedCount: 2 });
		expect(d?.slot).toEqual(slot);
		expect(d?.next).toEqual(new Date("2026-06-02T09:00:00Z"));
	});

	it("records a miss when it was off past the catch-up window", () => {
		const off: Gap = { kind: "off", from: after(-min(10)), to: after(min(420)) };
		const d = decide(state(), after(min(421)), () => off);
		expect(d).toMatchObject({ outcome: "missed_off", missedCount: 1 });
	});

	it("skips a late slot under the Skip policy, however short the delay", () => {
		const d = decide(state({ missedPolicy: "skip" }), after(min(5)), () => ({
			kind: "asleep",
			from: after(-1),
			to: after(min(4)),
		}));
		expect(d).toMatchObject({ outcome: "missed_asleep" });
	});

	it("gives an on-time slot under Skip no start deadline either", () => {
		expect(decide(state({ missedPolicy: "skip" }), after(1_000), noGap)).toEqual({
			slot,
			outcome: "started",
			gap: null,
			missedCount: 0,
			missedOverflow: false,
			next: new Date("2026-06-02T09:00:00Z"),
		});
	});

	it("labels a late slot with no recorded gap as late", () => {
		const d = decide(state({ missedPolicy: "skip" }), after(min(10)), noGap);
		expect(d?.outcome).toBe("missed_late");
	});

	it("records one miss when the whole backlog is older than the window", () => {
		const d = decide(
			state({ nextRunAt: new Date("2026-01-01T09:00:00Z") }),
			new Date("2026-06-01T20:00:00Z"),
			noGap,
			{ bound: 10 },
		);
		expect(d).toMatchObject({ outcome: "missed_late", missedOverflow: true });
		expect(d?.slot).toEqual(new Date("2026-01-01T09:00:00Z"));
		expect(d?.next).toEqual(new Date("2026-06-02T09:00:00Z"));
	});
});
