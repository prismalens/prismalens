// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
	CanonicalEvent,
	CronFire,
	CronFirePage,
	CronJob,
	ThreadScheduled,
} from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { beforeEach, expect } from "vitest";
import type { CronService } from "../../../src/automation/cron/cron.service.js";
import type { SessionLifecycleService } from "../../../src/automation/wakes/session-lifecycle.service.js";
import { onlyWhenAsked } from "./held-loops.js";
import { eventually, type ScenarioApp } from "./scenario-app.js";

/** Once a year, half a year from now: a beat hours or days ahead never reaches its next time. */
export const FAR_YEARLY = `0 0 1 ${((new Date().getUTCMonth() + 6) % 12) + 1} *`;

const STEP = 30_000;
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

// App modules are imported late: at import time the config is not yet the scenario's.
export const appModules = async () => ({
	CronService: (await import("../../../src/automation/cron/cron.service.js"))
		.CronService,
	SchedulesService: (
		await import("../../../src/automation/schedules/schedules.service.js")
	).SchedulesService,
	PrSubscriptionsService: (
		await import(
			"../../../src/threads/pr-subscriptions/pr-subscriptions.service.js"
		)
	).PrSubscriptionsService,
	PullRequestsService: (
		await import("../../../src/threads/pull-requests.service.js")
	).PullRequestsService,
	ThreadLifecycleService: (
		await import("../../../src/threads/thread-lifecycle.service.js")
	).ThreadLifecycleService,
	SessionLifecycleService: (
		await import("../../../src/automation/wakes/session-lifecycle.service.js")
	).SessionLifecycleService,
});

/** The app's own timed passes stay off, across restarts too: only the test's beats run. */
export async function holdAppLoops(): Promise<void> {
	const m = await appModules();
	onlyWhenAsked(m.CronService.prototype, "tick");
	onlyWhenAsked(m.SchedulesService.prototype, "kick");
	onlyWhenAsked(m.PrSubscriptionsService.prototype, "tick");
	onlyWhenAsked(m.ThreadLifecycleService.prototype, "tick");
}

/** When the test began: `hour(1)` stays the same time in a test that runs past the hour. */
let began: Date | null = null;

/** The top of the local hour, `n` hours from this one. */
export function hour(n: number): Date {
	const d = new Date(began ?? Date.now());
	d.setMinutes(0, 0, 0);
	d.setHours(d.getHours() + n);
	return d;
}

/** Local midnight, `n` days from today. */
export function midnight(n: number): Date {
	const d = new Date(began ?? Date.now());
	d.setHours(0, 0, 0, 0);
	d.setDate(d.getDate() + n);
	return d;
}

export function scheduledKit(pl: ScenarioApp) {
	beforeEach(() => {
		began = new Date();
	});
	const db = () => pl.prisma();

	/** A request that waits out the contract's shared 10/s throttle. */
	async function send(
		method: string,
		path: string,
		body?: unknown,
	): Promise<Response> {
		for (;;) {
			const res =
				method === "GET"
					? await pl.fetchRaw(path)
					: await pl.fetchAs(method, path, body);
			if (res.status !== 429) return res;
			await new Promise((r) => setTimeout(r, 300));
		}
	}

	/** The body of a 200; any other answer throws with its status and text. */
	async function call<T>(
		method: string,
		path: string,
		body?: unknown,
	): Promise<T> {
		const res = await send(method, path, body);
		const text = await res.text();
		if (!res.ok)
			throw new Error(
				`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`,
			);
		return JSON.parse(text) as T;
	}

	const fires = async (threadId: string, jobId: string): Promise<CronFire[]> =>
		(
			await call<CronFirePage>(
				"GET",
				`/threads/${threadId}/cron/${jobId}/fires?limit=100`,
			)
		).fires;
	const jobs = async (threadId: string): Promise<CronJob[]> =>
		(await call<{ jobs: CronJob[] }>("GET", `/threads/${threadId}/cron`)).jobs;
	const jobView = async (threadId: string, jobId: string) =>
		(await jobs(threadId)).find((j) => j.id === jobId);
	const scheduled = (threadId: string) =>
		call<ThreadScheduled>("GET", `/threads/${threadId}/scheduled`);
	const resume = (threadId: string) =>
		call<{ resumed: number }>("POST", `/threads/${threadId}/scheduled/resume`);

	const row = async (id: string) =>
		(await db()).thread.findUniqueOrThrow({ where: { id } });

	const ended = (id: string) =>
		eventually(
			() => row(id),
			(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
			"the turn to end",
			STEP,
		);

	async function events(id: string): Promise<CanonicalEvent[]> {
		const rows = await (await db()).threadEvent.findMany({
			where: { threadId: id },
			orderBy: [{ seq: "asc" }, { branchId: "asc" }],
		});
		return rows.map((r) => JSON.parse(r.event) as CanonicalEvent);
	}

	/** Every prompt the thread's agent received after its opening one. */
	async function prompts(id: string): Promise<string[]> {
		const session = (await row(id)).acpSessionId;
		const log = join(pl.fakeState, "prompts.jsonl");
		if (!existsSync(log)) return [];
		return readFileSync(log, "utf8")
			.split("\n")
			.filter(Boolean)
			.map(
				(l) =>
					JSON.parse(l) as { sessionId: string; prompt: { text?: string }[] },
			)
			.filter((p) => p.sessionId === session)
			.map((p) => p.prompt.map((b) => b.text ?? "").join(""))
			.slice(1);
	}

	function provider<T>(token: { name: string }): T {
		const found = pl.resolve<T>(token);
		if (!found) throw new Error(`the app provides no ${token.name}`);
		return found;
	}

	const tick = async (now: Date) =>
		provider<CronService>((await appModules()).CronService).tick(now);

	/** One cron pass and one wake pass at `now`, any turn they start, then the pass that records it. */
	async function beat(id: string, now: Date = new Date()): Promise<void> {
		await ended(id);
		await tick(now);
		await provider<SessionLifecycleService>(
			(await appModules()).SessionLifecycleService,
		).process(now);
		await pl.tick();
		await ended(id);
		await tick(now);
	}

	async function finished(): Promise<string> {
		const id = await pl.startChat(`Look at the pool ${Math.random()}`, "auto");
		await ended(id);
		return id;
	}

	/** A thread whose turn is running, held at an ask. */
	async function held(): Promise<{ id: string; askId: string }> {
		const id = await pl.startChat("BooksSlow fake-session:ask");
		const all = await eventually(
			() => events(id),
			(es) => es.some((e) => e.kind === "permission_ask"),
			"the ask",
			STEP,
		);
		const ask = all.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		return { id, askId: ask.askId };
	}

	async function approve(id: string, askId: string): Promise<void> {
		expect(
			(
				await send("POST", `${threadPath(id)}/asks/${askId}`, {
					decision: "approve",
				})
			).status,
		).toBe(200);
		await ended(id);
	}

	/** The person's Stop. */
	async function stop(id: string): Promise<void> {
		expect((await send("POST", `${threadPath(id)}/cancel`, {})).status).toBe(
			200,
		);
		await ended(id);
	}

	async function job(
		threadId: string,
		name: string,
		over: Record<string, unknown> = {},
	) {
		return (await db()).cronJob.create({
			data: {
				threadId,
				name,
				prompt: `prompt of ${name}`,
				schedule: "0 * * * *",
				recurring: true,
				nextAt: hour(2),
				...over,
			},
		});
	}

	const jobRow = async (id: string) =>
		(await db()).cronJob.findUniqueOrThrow({ where: { id } });

	return {
		db,
		send,
		call,
		fires,
		jobs,
		jobView,
		scheduled,
		resume,
		row,
		ended,
		events,
		prompts,
		tick,
		beat,
		finished,
		held,
		approve,
		stop,
		job,
		jobRow,
	};
}

/** A record without its ids, which no rule fixes. */
export const shape = ({ id: _id, batchId: _batch, ...rest }: CronFire) => rest;

export function record(
	job: { id: string; name: string },
	at: Date,
	outcome: CronFire["outcome"],
	over: Partial<CronFire> = {},
) {
	return {
		jobId: job.id,
		jobName: job.name,
		dueAt: at.toISOString(),
		lastDueAt: at.toISOString(),
		count: 1,
		outcome,
		heldBy: null,
		runNow: false,
		...over,
	};
}
