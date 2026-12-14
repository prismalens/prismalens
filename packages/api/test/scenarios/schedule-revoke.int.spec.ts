// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AllowedAsk,
	type CanonicalEvent,
	type Schedule,
	type ScheduleInput,
	type ScheduleTick,
} from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

type Updated = Schedule & { clearedGrants: { count: number; identities: AllowedAsk[] } };

const NOTHING = { count: 0, identities: [] };

const events = async (runId: string): Promise<CanonicalEvent[]> =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(runId)}/events?limit=200`)).events;

const finished = (runId: string) =>
	eventually(
		() => pl.investigation(runId),
		(i) => !["pending", "running"].includes(i.status),
		"the run to finish",
		40_000,
	);

async function create(
	name: string,
	subject: "service" | "project" = "service",
): Promise<{ schedule: Schedule; input: ScheduleInput }> {
	const service = await pl.serviceWithRepo(name);
	const repositoryId = subject === "project" ? await repositoryOf(service.id) : null;
	const input: ScheduleInput = {
		name: `${name} check`,
		serviceId: subject === "service" ? service.id : null,
		repositoryId,
		runbook: null,
		brief: "Check the service fake-session:ask",
		recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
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

async function repositoryOf(serviceId: string): Promise<string> {
	const link = await (await pl.prisma()).serviceRepository.findFirstOrThrow({
		where: { serviceId },
	});
	return link.repositoryId;
}

const start = async (scheduleId: string): Promise<string> => {
	const tick = await pl.api<ScheduleTick>(`/schedules/${scheduleId}/run`, { method: "POST" });
	if (!tick.run) throw new Error(`no run for the tick: ${JSON.stringify(tick)}`);
	return tick.run.id;
};

/** Waits until the run either asks or has had the call answered for it. */
const firstAnswerOrAsk = async (runId: string): Promise<"asked" | "allowed" | "refused"> => {
	const seen = await eventually(
		() => events(runId),
		(all) => all.some((e) => e.kind === "permission_ask" || e.kind === "permission_answer"),
		"an ask or an answer",
		40_000,
	);
	if (seen.some((e) => e.kind === "permission_ask")) return "asked";
	const answer = seen.find((e) => e.kind === "permission_answer");
	return answer?.kind === "permission_answer" && answer.outcome === "allowed" ? "allowed" : "refused";
};

const askIdOf = async (runId: string): Promise<string> => {
	const ask = (await events(runId)).find((e) => e.kind === "permission_ask");
	if (ask?.kind !== "permission_ask") throw new Error("no permission ask");
	return ask.askId;
};

const answer = (runId: string, askId: string, body: object) =>
	pl.api<{ outcome: string }>(`${threadPath(runId)}/asks/${askId}`, { method: "POST", body });

const readSchedule = async (scheduleId: string) =>
	(await pl.api<{ schedule: Schedule }>(`/schedules/${scheduleId}`)).schedule;

const grantsOf = async (scheduleId: string): Promise<AllowedAsk[]> =>
	(await readSchedule(scheduleId)).alwaysAllow;

/** One run answered with Always allow; returns the grant the schedule now holds. */
async function grant(scheduleId: string, previous: AllowedAsk[] = []): Promise<AllowedAsk> {
	const runId = await start(scheduleId);
	expect(await firstAnswerOrAsk(runId)).toBe("asked");
	await answer(runId, await askIdOf(runId), { decision: "approve", always: true });
	await finished(runId);
	const grants = await grantsOf(scheduleId);
	expect(grants.slice(0, -1)).toEqual(previous);
	const held = grants.at(-1);
	if (!held) throw new Error("No grant after approval");
	expect(previous).not.toContainEqual(held);
	return held;
}

async function twoGrants(initial: Schedule, input: ScheduleInput) {
	const held = await grant(initial.id);
	const alternate = await update(initial, {
		...input,
		brief: "Check another path fake-session:ask-restart",
		report: false,
	});
	const other = await grant(initial.id, [held]);
	const schedule = await update(alternate, input);
	expect(schedule.alwaysAllow).toEqual([held, other]);
	return { schedule, held, other };
}

const update = (
	schedule: Schedule,
	input: ScheduleInput,
	revoke?: AllowedAsk,
): Promise<Updated> =>
	pl.api<Updated>(`/schedules/${schedule.id}`, {
		method: "PUT",
		body: { revision: schedule.revision, schedule: input, ...(revoke ? { revoke } : {}) },
	});

/** The next run's first gate, then deny it if it asked, so no run is left waiting. */
async function nextRun(scheduleId: string): Promise<"asked" | "allowed" | "refused"> {
	const runId = await start(scheduleId);
	const gate = await firstAnswerOrAsk(runId);
	if (gate === "asked") await answer(runId, await askIdOf(runId), { decision: "deny" });
	await finished(runId);
	return gate;
}

describe("Revoking a schedule's Always allow grants (#1365)", () => {
	it("Given two grants, When one is revoked by kind and identity, Then it is reported, the other and the schedule stay, and the next run asks", async () => {
		const { schedule: initial, input } = await create("revoke-one");
		const { schedule, held, other } = await twoGrants(initial, input);

		const updated = await update(schedule, input, held);

		expect(updated.clearedGrants).toEqual({ count: 1, identities: [held] });
		expect(updated).toMatchObject({
			id: schedule.id,
			name: input.name,
			enabled: true,
			revision: schedule.revision + 1,
			alwaysAllow: [other],
		});
		expect(await grantsOf(schedule.id)).toEqual([other]);
		expect(await nextRun(schedule.id)).toBe("asked");
	});

	it("Given a grant, When a revoke differs in kind or in identity, or none is sent, Then nothing is reported cleared and the call is still allowed", async () => {
		const { schedule, input } = await create("revoke-miss");
		const held = await grant(schedule.id);

		const wrongKind = await update(schedule, input, { kind: "execute", identity: held.identity });
		expect(held.kind).not.toBe("execute");
		expect(wrongKind.clearedGrants).toEqual(NOTHING);
		const wrongIdentity = await update(wrongKind, input, { kind: held.kind, identity: "a".repeat(64) });
		expect(wrongIdentity.clearedGrants).toEqual(NOTHING);
		const renamed = await update(wrongIdentity, { ...input, name: "revoke-miss renamed" });
		expect(renamed.clearedGrants).toEqual(NOTHING);
		expect(renamed.name).toBe("revoke-miss renamed");
		expect(renamed.alwaysAllow).toEqual([held]);

		expect(await nextRun(schedule.id)).toBe("allowed");
	});

	const moves: Array<{
		what: string;
		subject: "service" | "project";
		change: (input: ScheduleInput) => Promise<Partial<ScheduleInput>>;
	}> = [
		{
			what: "service",
			subject: "service",
			change: async () => ({ serviceId: (await pl.serviceWithRepo("moved-service")).id }),
		},
		{
			what: "repository",
			subject: "project",
			change: async () => ({
				repositoryId: await repositoryOf((await pl.serviceWithRepo("moved-repo")).id),
			}),
		},
		{ what: "harness", subject: "service", change: async () => ({ harness: "opencode" }) },
		{
			what: "agent instance",
			subject: "service",
			change: async () => ({
				agentInstance: (
					await pl.api<{ id: string }>("/settings/agent-instances", {
						method: "POST",
						body: { harness: "claude-code", label: "Second sign-in" },
					})
				).id,
			}),
		},
	];

	it.each(moves)(
		"Given two grants, When the schedule's $what changes, Then every grant is cleared and reported",
		async ({ what, subject, change }) => {
			const { schedule: initial, input } = await create(`move-${what.replace(" ", "-")}`, subject);
			const { schedule, held, other } = await twoGrants(initial, input);
			const binding = await change(input);
			const changed = { ...input, ...binding };

			const updated = await update(schedule, changed);

			expect(updated).toMatchObject(binding);
			expect(updated.clearedGrants).toEqual({ count: 2, identities: [held, other] });
			expect(updated.alwaysAllow).toEqual([]);
			expect(await readSchedule(schedule.id)).toMatchObject({ ...binding, alwaysAllow: [] });
		},
	);

	it("Given an ask from before an edit, When it is answered Always allow, Then it is refused 409 CONFLICT and no grant is stored", async () => {
		const { schedule, input } = await create("stale-ask");
		const runId = await start(schedule.id);
		expect(await firstAnswerOrAsk(runId)).toBe("asked");
		const askId = await askIdOf(runId);
		await update(schedule, { ...input, name: "stale-ask renamed" });

		const res = await pl.fetchAs("POST", `${threadPath(runId)}/asks/${askId}`, {
			decision: "approve",
			always: true,
		});
		const body = (await res.json()) as { code?: string };

		expect({ status: res.status, code: body.code }).toEqual({ status: 409, code: "CONFLICT" });
		expect(await grantsOf(schedule.id)).toEqual([]);
		await answer(runId, askId, { decision: "deny" });
		await finished(runId);
		expect(await nextRun(schedule.id)).toBe("asked");
	});
});
