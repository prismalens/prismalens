// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	type Schedule,
	type ScheduleInput,
	type ScheduleTick,
} from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 }); // slowest test 9905 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const events = async (runId: string): Promise<CanonicalEvent[]> =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(runId)}/events?limit=200`)).events;

/** Whether each write the run's agent attempted was carried out, from its own tool results. */
const writes = async (runId: string): Promise<boolean[]> =>
	(await events(runId)).flatMap((e) =>
		e.kind === "tool_result" && e.result.toolCallId === "toolu_02" ? [e.result.ok] : [],
	);

const finished = (runId: string) =>
	eventually(
		() => pl.investigation(runId),
		(i) => !["pending", "running"].includes(i.status),
		"the run to finish",
		40_000,
	);

async function create(name: string): Promise<{ schedule: Schedule; input: ScheduleInput }> {
	const service = await pl.serviceWithRepo(name);
	const input: ScheduleInput = {
		name: `${name} check`,
		serviceId: service.id,
		repositoryId: null,
		runbook: null,
		brief: "Check the service fake-session:ask",
		// These checks use Run now. A wall-clock slot can fire during restart and take the next run.
		recurrence: { type: "interval", everyMinutes: 60, anchorAt: new Date().toISOString() },
		harness: "claude-code",
		model: null,
		effort: null,
		accessLevel: "supervised",
		report: true,
		whenAsks: "wait",
		missedPolicy: "run_once",
		catchUpMinutes: 60,
	};
	const schedule = await pl.api<Schedule>("/schedules", { method: "POST", body: input });
	return { schedule, input };
}

const start = async (scheduleId: string): Promise<string> => {
	const tick = await pl.api<ScheduleTick>(`/schedules/${scheduleId}/run`, { method: "POST" });
	if (!tick.run) throw new Error(`no run for the tick: ${JSON.stringify(tick)}`);
	return tick.run.id;
};

/** Waits until the run either asks or has had the call answered for it. */
const firstAnswerOrAsk = async (runId: string): Promise<"asked" | "allowed"> => {
	const seen = await eventually(
		() => events(runId),
		(all) => all.some((e) => e.kind === "permission_ask" || e.kind === "permission_answer"),
		"an ask or an answer",
		40_000,
	);
	const ask = seen.find((e) => e.kind === "permission_ask");
	if (ask) return "asked";
	const answer = seen.find((e) => e.kind === "permission_answer");
	return answer?.kind === "permission_answer" && answer.outcome === "allowed" ? "allowed" : "asked";
};

const askIdOf = async (runId: string): Promise<string> => {
	const ask = (await events(runId)).find((e) => e.kind === "permission_ask");
	if (ask?.kind !== "permission_ask") throw new Error("no permission ask");
	return ask.askId;
};

const answer = (runId: string, askId: string, body: object) =>
	pl.api<{ outcome: string }>(`${threadPath(runId)}/asks/${askId}`, { method: "POST", body });

/** One run whose ask is answered with Always allow, so its schedule holds a grant. */
async function grant(scheduleId: string): Promise<string> {
	const runId = await start(scheduleId);
	expect(await firstAnswerOrAsk(runId)).toBe("asked");
	await answer(runId, await askIdOf(runId), { decision: "approve", always: true });
	await finished(runId);
	return runId;
}

const restart = async () => {
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	await pl.boot();
};

describe("AP-03: a schedule's Always allow grant (#1365)", () => {
	it("Given an approve without always, When the schedule runs again, Then it asks again", async () => {
		const { schedule } = await create("onceonly");
		const first = await start(schedule.id);
		expect(await firstAnswerOrAsk(first)).toBe("asked");
		await answer(first, await askIdOf(first), { decision: "approve" });
		await finished(first);
		expect(await writes(first)).toEqual([true]);

		const second = await start(schedule.id);
		expect(await firstAnswerOrAsk(second)).toBe("asked");
		expect(await writes(second)).toEqual([]);
		await answer(second, await askIdOf(second), { decision: "deny" });
		await finished(second);
		expect(await writes(second)).toEqual([false]);
	});

	it("Given an Always allow grant, When the schedule runs again and after a restart, Then the same call is allowed once per run, and a deleted schedule's grant does not carry to a new one", async () => {
		const { schedule, input } = await create("reuse");
		expect(await writes(await grant(schedule.id))).toEqual([true]);

		const second = await start(schedule.id);
		expect(await firstAnswerOrAsk(second)).toBe("allowed");
		await finished(second);
		expect(await writes(second)).toEqual([true]);

		await restart();
		const third = await start(schedule.id);
		expect(await firstAnswerOrAsk(third)).toBe("allowed");
		await finished(third);
		expect(await writes(third)).toEqual([true]);

		await pl.api(`/schedules/${schedule.id}`, { method: "DELETE" });
		const fresh = await pl.api<Schedule>("/schedules", { method: "POST", body: input });
		const fourth = await start(fresh.id);
		expect(await firstAnswerOrAsk(fourth)).toBe("asked");
		await answer(fourth, await askIdOf(fourth), { decision: "deny" });
		await finished(fourth);
		expect(await writes(fourth)).toEqual([false]);
	});

	it("Given a grant, When the schedule is moved to another service, Then the same call asks again", async () => {
		const { schedule, input } = await create("moved-from");
		await grant(schedule.id);
		const other = await pl.serviceWithRepo("moved-to");
		await pl.api(`/schedules/${schedule.id}`, {
			method: "PUT",
			body: { revision: schedule.revision, schedule: { ...input, serviceId: other.id } },
		});

		const next = await start(schedule.id);
		expect(await firstAnswerOrAsk(next)).toBe("asked");
		await answer(next, await askIdOf(next), { decision: "deny" });
		await finished(next);
		expect(await writes(next)).toEqual([false]);
	});

	it.skip("skip until PERM1-b (X7): a project-wide grant applies across threads of one project and not another", () => {});
});
