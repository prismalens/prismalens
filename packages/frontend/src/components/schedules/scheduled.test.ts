// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Schedule, ThreadSchedule } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	byProject,
	found,
	inOrder,
	ofSchedule,
	ofThreadSchedule,
	type Scheduled,
} from "./scheduled";

const AT = "2026-03-02T09:00:00.000Z";
const NEXT = "2027-03-03T09:00:00.000Z";
const daily = { type: "cron", expr: "0 9 * * *", timezone: "UTC" } as const;
const once = { type: "once", at: AT } as const;

const schedule = (over: Partial<Schedule> = {}) =>
	({
		id: "s1",
		name: "Check",
		brief: "Look",
		repositoryId: null,
		repositoryName: null,
		recurrence: daily,
		description: "Every day at 09:00",
		enabled: true,
		pausedReason: null,
		nextRunAt: NEXT,
		lastTick: null,
		waitsFor: null,
		harness: "opencode",
		model: null,
		...over,
	}) as Schedule;

const inThread = (job: Partial<ThreadSchedule["job"]> = {}) =>
	({
		job: {
			id: "j1",
			name: "Nudge",
			prompt: "Carry on",
			recurrence: daily,
			recurring: true,
			paused: null,
			next: NEXT,
			pending: false,
			lastFiredAt: null,
			...job,
		},
		description: "Every day at 09:00",
		threadId: "t1",
		title: "Cache work",
		repositoryId: null,
		repositoryName: null,
	}) as ThreadSchedule;

describe("a schedule that starts a new thread", () => {
	const tick = { decidedAt: AT, run: { id: "run-1" } } as Schedule["lastTick"];

	it.each([
		["off with a reason can't send", { enabled: false, pausedReason: "The agent is gone." }, "stuck", "The agent is gone."],
		["off with no reason is off", { enabled: false }, "off", null],
		["on is on", {}, "on", null],
		["one time, on, with no next time is finished", { recurrence: once, nextRunAt: null }, "sent", null],
		["one time, off, with no next time is off", { recurrence: once, nextRunAt: null, enabled: false }, "off", null],
	] as const)("%s", (_, over, state, why) => {
		const s = ofSchedule(schedule(over));
		expect([s.state, s.stuck]).toEqual([state, why]);
	});

	it("a finished one says when it was sent and to which thread", () => {
		const s = ofSchedule(
			schedule({ recurrence: once, nextRunAt: null, lastTick: tick }),
		);
		expect(s.sent).toEqual({ threadId: "run-1", at: AT });
	});
});

describe("what a row knows of each kind", () => {
	it("is found by the schedule's id, and runs with its agent, model, effort and access", () => {
		const s = ofSchedule(
			schedule({ model: "m1", effort: "high", accessLevel: "supervised" }),
		);
		expect([s.id, s.agent]).toEqual([
			"s1",
			{
				harness: "opencode",
				model: "m1",
				effort: "high",
				access: "supervised",
			},
		]);
	});

	it("gives a schedule with no saved access the automatic runs' level", () => {
		expect(
			ofSchedule(schedule({ effort: null, accessLevel: null })).agent,
		).toEqual({
			harness: "opencode",
			model: null,
			effort: null,
			access: "auto",
		});
	});

	it("is found by the job's id for a thread's own, with no agent of its own", () => {
		const s = ofThreadSchedule(inThread());
		expect([s.id, s.agent]).toEqual(["j1", null]);
	});
});

describe("a schedule that messages one thread", () => {
	const gone = { recurring: false, next: null, lastFiredAt: AT };

	it.each([
		["whose times can't be read can't send", { recurrence: null }, "stuck", "Its saved times can't be read."],
		["paused by a Stop is held", { paused: "stopped" }, "held", null],
		["switched off is off", { paused: "paused" }, "off", null],
		["one time that went is finished", gone, "sent", null],
		["one time still waiting for the thread is on", { ...gone, pending: true }, "on", null],
		["one time held by a Stop is held, not finished", { ...gone, paused: "stopped" }, "held", null],
		["repeating with no next time is not finished", { next: null }, "on", null],
	] as const)("%s", (_, job, state, why) => {
		const s = ofThreadSchedule(inThread(job));
		expect([s.state, s.stuck]).toEqual([state, why]);
	});

	it("a finished one says when it was sent and to its thread", () => {
		expect(ofThreadSchedule(inThread(gone)).sent).toEqual({
			threadId: "t1",
			at: AT,
		});
	});
});

const item = (over: Partial<Scheduled>): Scheduled => ({
	...ofSchedule(schedule()),
	...over,
});

describe("the order of a list", () => {
	it("is can't send, on by next time, held, off, finished", () => {
		const list = [
			item({ name: "a-sent", state: "sent", next: null }),
			item({ name: "b-off", state: "off", next: null }),
			item({ name: "c-held", state: "held", next: null }),
			item({ name: "d-later", state: "on", next: "2027-05-01T00:00:00.000Z" }),
			item({ name: "e-sooner", state: "on", next: "2027-04-01T00:00:00.000Z" }),
			item({ name: "f-stuck", state: "stuck", next: null }),
		];
		expect(inOrder(list).map((s) => s.name)).toEqual([
			"f-stuck",
			"e-sooner",
			"d-later",
			"c-held",
			"b-off",
			"a-sent",
		]);
	});
});

describe("grouping by project", () => {
	it("orders projects by their name without the owner, with No project last", () => {
		const of = (name: string, id: string | null, project: string | null) =>
			item({ name, project: { id, name: project } });
		const groups = byProject([
			of("none", null, null),
			of("web", "p1", "acme/web"),
			of("api", "p2", "zed/api"),
			of("web too", "p1", "acme/web"),
		]);
		expect(
			groups.map((g) => [g.key, g.name, g.rows.map((r) => r.name)]),
		).toEqual([
			["p2", "zed/api", ["api"]],
			["p1", "acme/web", ["web", "web too"]],
			["", null, ["none"]],
		]);
	});
});

describe("search", () => {
	const s = item({
		name: "Nightly check",
		message: "secret-word",
		project: { id: "p1", name: "acme/web" },
		thread: { id: "t1", title: "Cache work" },
	});

	it.each([
		["NIGHTLY", true],
		["acme", true],
		["cache", true],
		["nightly web cache", true],
		["nightly billing", false],
		["secret-word", false],
	])("%s finds it: %s", (query, hit) => {
		expect(found(s, query)).toBe(hit);
	});

	it("finds a schedule with no project by those words", () => {
		expect(found(item({}), "no project")).toBe(true);
	});
});
