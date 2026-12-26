// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 30_000 });
const pl = new ScenarioApp();
beforeAll(async () => { await pl.boot(); }, 60_000);
afterAll(async () => { await pl.dispose(); });

it("refuses an unknown instance before starting a thread", async () => {
	const id = "clunknowninstance12345678";
	const opens = join(pl.fakeState, "opens.jsonl");
	const before = existsSync(opens) ? readFileSync(opens, "utf8") : "";
	const response = await pl.fetchAs("POST", "/threads", {
		subject: { kind: "none" }, text: "test", harness: "claude-code", agentInstance: id,
	});
	expect(response.status).toBe(412);
	expect(await response.json()).toMatchObject({ code: "PRECONDITION_FAILED", message: `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.` });
	expect(existsSync(opens) ? readFileSync(opens, "utf8") : "").toBe(before);
});

it("previews a handoff to another instance of the same agent", async () => {
	const a = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Preview A" } });
	const b = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Preview B" } });
	const started = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Check handoff", harness: "claude-code", agentInstance: a.id } });
	await eventually(() => pl.api<{ status: string }>(`${threadPath(started.investigationId)}`), (run) => run.status === "completed", "initial turn", 20_000);
	const preview = await pl.api<{ route: string; harness: string; agentInstance: string }>(`${threadPath(started.investigationId)}/handoff?harness=claude-code&agentInstance=${b.id}`);
	expect(preview).toMatchObject({ route: "handoff", harness: "claude-code", agentInstance: b.id });
});

it("refuses a follow-up naming an unknown instance without starting it", async () => {
	const id = "clunknowninstance12345678";
	const started = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Initial turn", harness: "claude-code" } });
	await eventually(() => pl.api<{ status: string }>(`${threadPath(started.investigationId)}`), (run) => run.status === "completed", "initial turn", 20_000);
	const opens = join(pl.fakeState, "opens.jsonl");
	const before = existsSync(opens) ? readFileSync(opens, "utf8") : "";
	const response = await pl.fetchAs("POST", `${threadPath(started.investigationId)}/messages`, { text: "Follow up", harness: "claude-code", agentInstance: id });
	expect(response.status).toBe(412);
	expect(await response.json()).toMatchObject({ code: "PRECONDITION_FAILED", message: `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.` });
	expect(existsSync(opens) ? readFileSync(opens, "utf8") : "").toBe(before);
});

it("each isolated instance resumes its own session after reboot", async () => {
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code", threadTitles: { enabled: false } } });
	const a = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "A" } });
	const b = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "B" } });
	async function start(instance: string) {
		const started = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Remember PL-MARK-alpha fake-session:echo", harness: "claude-code", agentInstance: instance } });
		const run = await eventually(() => pl.api<{ status: string; acpSessionId: string | null }>(`${threadPath(started.investigationId)}`), (r) => r.status === "completed", "initial turn", 20_000);
		if (!run.acpSessionId) throw new Error("the initial turn did not save a session");
		return { id: started.investigationId, session: run.acpSessionId };
	}
	const first = await start(a.id);
	const second = await start(b.id);
	expect(first.session).not.toBe(second.session);
	await pl.stop();
	await pl.boot();
	const file = join(pl.fakeState, "opens.jsonl");
	const before = readFileSync(file, "utf8").trim().split(/\r?\n/).length;
	for (const run of [first, second]) {
		await pl.api(`${threadPath(run.id)}/messages`, { method: "POST", body: { text: "PL-RECALL check" } });
		await eventually(() => pl.api<{ status: string; liveTurn?: string | null }>(`${threadPath(run.id)}`), (r) => r.status === "completed" && r.liveTurn === null, "follow-up", 20_000);
	}
	const opened = readFileSync(file, "utf8").trim().split(/\r?\n/).slice(before).map((line) => JSON.parse(line) as { method: string; sessionId: string });
	expect(opened.filter((entry) => entry.method === "session/load").map((entry) => entry.sessionId)).toEqual([first.session, second.session]);
});


it("refuses a schedule bound to an unknown instance", async () => {
	const id = "clunknowninstance12345678";
	const project = await pl.projectWithRepo("instance-refusal");
	const response = await pl.fetchAs("POST", "/schedules", {
		name: "Check", runbook: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" }, harness: "claude-code", agentInstance: id, model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60, repositoryId: project.id, accessLevel: null, report: true, whenAsks: "decide",
	});
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({ code: "BAD_REQUEST", message: `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.` });
});

it("run-now on a schedule bound to a gone instance makes a thread that fails with the exact message and opens no agent", async () => {
	const id = "clunknowninstance12345678";
	const project = await pl.projectWithRepo("gone-instance-schedule");
	const schedule = await pl.api<{ id: string }>("/schedules", { method: "POST", body: {
		name: "Check", runbook: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" }, harness: "claude-code", model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60, repositoryId: project.id, accessLevel: null, report: true, whenAsks: "decide",
	} });
	const prisma = await pl.prisma();
	await prisma.schedule.update({ where: { id: schedule.id }, data: { agentInstance: id } });
	const before = await prisma.investigation.count();
	const opens = join(pl.fakeState, "opens.jsonl");
	const opened = existsSync(opens) ? readFileSync(opens, "utf8") : "";
	const tick = await pl.api<{ run?: { id: string } | null }>(`/schedules/${schedule.id}/run`, { method: "POST" });
	if (!tick.run) throw new Error(`no run: ${JSON.stringify(tick)}`);
	const runId = tick.run.id;
	const run = await eventually(() => prisma.investigation.findUniqueOrThrow({ where: { id: runId } }), (r) => !["pending", "running"].includes(r.status) && r.liveTurn === null, "the run to end", 20_000);
	expect(run.status).toBe("failed");
	expect(run.error).toBe(`Agent instance ${id} does not exist. Choose another agent in Settings → Agents.`);
	expect(await prisma.investigation.count()).toBe(before + 1);
	const events = await pl.api<{ events: { kind: string; text?: string }[] }>(`${threadPath(runId)}/events?limit=200`);
	expect(events.events.flatMap((e) => (e.kind === "operator_message" ? [e.text] : []))).toEqual([expect.stringContaining("Check service")]);
	await pl.tick();
	expect(existsSync(opens) ? readFileSync(opens, "utf8") : "").toBe(opened);
});

it("a schedule keeps its instance when the default agent changes", async () => {
	const project = await pl.projectWithRepo("instance-schedule");
	const instance = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Scheduled" } });
	const schedule = await pl.api<{ id: string; agentInstance: string | null }>("/schedules", { method: "POST", body: {
		name: "Check", runbook: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" }, harness: "claude-code", agentInstance: instance.id, model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60, repositoryId: project.id, accessLevel: null, report: true, whenAsks: "decide",
	} });
	expect(schedule.agentInstance).toBe(instance.id);
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
	const tick = await pl.api<{ outcome: string; run?: { id: string } | null }>(`/schedules/${schedule.id}/run`, { method: "POST" });
	expect(tick.outcome).toBe("run_now");
	const detail = await eventually(() => pl.api<{ ticks: Array<{ outcome: string; run: { id: string; status: string } | null }> }>(`/schedules/${schedule.id}`), (d) => d.ticks.some((t) => t.outcome === "run_now" && t.run?.status === "completed"), "scheduled run", 30_000);
	const run = detail.ticks.find((t) => t.outcome === "run_now")?.run;
	if (!run) throw new Error("scheduled run missing");
	const prisma = await pl.prisma();
	const investigation = await prisma.investigation.findUnique({ where: { id: run.id } });
	expect(investigation?.agentInstance).toBe(instance.id);
	const response = await pl.api<{ agentInstance?: string | null }>(`${threadPath(run.id)}`);
	expect(response.agentInstance).toBe(instance.id);
	const job = await prisma.job.findUnique({ where: { investigationId: run.id } });
	if (!job) throw new Error("scheduled job missing");
	expect(JSON.parse(job.payload)).toMatchObject({ agentInstance: instance.id });
}, 60_000);

it("a follow-up without a harness refuses an unknown instance without changing the thread", async () => {
	const id = "clunknowninstance12345678";
	const started = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Initial turn", harness: "claude-code" } });
	await eventually(() => pl.api<{ status: string; agentInstance: string | null }>(`${threadPath(started.investigationId)}`), (run) => run.status === "completed", "initial turn", 20_000);
	// The completion status precedes the job's last update to the thread.
	const prisma = await pl.prisma();
	await eventually(() => prisma.job.count({ where: { investigationId: started.investigationId, status: { in: ["pending", "running"] } } }), (count) => count === 0, "initial job settled", 20_000);
	const before = await pl.api(threadPath(started.investigationId));
	const opens = join(pl.fakeState, "opens.jsonl");
	const opened = existsSync(opens) ? readFileSync(opens, "utf8") : "";
	const response = await pl.fetchAs("POST", `${threadPath(started.investigationId)}/messages`, { text: "Follow up", agentInstance: id });
	expect(response.status).toBe(412);
	expect(await response.json()).toMatchObject({ code: "PRECONDITION_FAILED", message: `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.` });
	expect(await pl.api(`/threads/${started.investigationId}`)).toEqual(before);
	expect(existsSync(opens) ? readFileSync(opens, "utf8") : "").toBe(opened);
});

it("a follow-up without a harness runs on the selected instance", async () => {
	const instance = await pl.api<{ id: string; home: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Follow-up" } });
	const started = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Initial turn", harness: "claude-code" } });
	await eventually(() => pl.api<{ status: string }>(`${threadPath(started.investigationId)}`), (run) => run.status === "completed", "initial turn", 20_000);
	await pl.api(`${threadPath(started.investigationId)}/messages`, { method: "POST", body: { text: "Check fake-session:instance-env", agentInstance: instance.id } });
	const run = await eventually(() => pl.api<{ status: string; agentInstance: string | null; liveTurn: string | null }>(`${threadPath(started.investigationId)}`), (r) => r.status === "completed" && r.liveTurn === null && r.agentInstance === instance.id, "follow-up", 20_000);
	expect(run.agentInstance).toBe(instance.id);
	const events = await pl.api<{ events: unknown[] }>(`${threadPath(started.investigationId)}/events?limit=200`);
	expect(JSON.stringify(events)).toContain(`INSTANCE_ENV=${instance.home.replaceAll("\\", "\\\\")}|:END`);
});

it("a background check refuses an unknown instance", async () => {
	const id = "clunknowninstance12345678";
	const response = await pl.fetchAs("POST", "/settings/harness/check", { id: "claude-code", background: true, agentInstance: id });
	expect(response.status).toBe(412);
	expect(await response.json()).toMatchObject({ code: "PRECONDITION_FAILED", message: `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.` });
});

it("schedule updates retain, replace and clear the instance binding", async () => {
	const project = await pl.projectWithRepo("update-instance-schedule");
	const a = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Schedule A" } });
	const b = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Schedule B" } });
	const input = { name: "Check", runbook: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" }, harness: "claude-code", model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60, repositoryId: project.id, accessLevel: null, report: true, whenAsks: "decide" };
	const schedule = await pl.api<{ id: string; revision: number }>("/schedules", { method: "POST", body: { ...input, agentInstance: a.id } });
	const read = () => pl.api<{ schedule: { agentInstance: string | null; revision: number } }>(`/schedules/${schedule.id}`);
	await pl.api(`/schedules/${schedule.id}`, { method: "PUT", body: { revision: schedule.revision, schedule: input } });
	const first = (await read()).schedule;
	expect(first.agentInstance).toBe(a.id);
	await pl.api(`/schedules/${schedule.id}`, { method: "PUT", body: { revision: first.revision, schedule: { ...input, agentInstance: b.id } } });
	const second = (await read()).schedule;
	expect(second.agentInstance).toBe(b.id);
	await pl.api(`/schedules/${schedule.id}`, { method: "PUT", body: { revision: second.revision, schedule: { ...input, harness: "codex" } } });
	expect((await read()).schedule.agentInstance).toBeNull();
});

it("changing strict environment clears an isolated check while its binary is absent", async () => {
	const instance = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Strict check" } });
	const result = await pl.api<{ outcome: string }>("/settings/harness/check", { method: "POST", body: { id: "claude-code", agentInstance: instance.id } });
	expect(result.outcome).toBe("answers-acp");
	const path = process.env.PATH;
	try {
		process.env.PATH = pl.workspace;
		const absent = await pl.api<{ harnesses: Array<{ id: string; installed: boolean }> }>("/settings/harnesses");
		expect(absent.harnesses.find((row) => row.id === "claude-code")?.installed).toBe(false);
		await pl.api("/settings/harness", { method: "PATCH", body: { strictEnv: true } });
	} finally {
		process.env.PATH = path;
	}
	const status = await pl.api<{ instances: Array<{ id: string; checked: unknown }> }>("/settings/harnesses");
	expect(status.instances.find((row) => row.id === instance.id)?.checked).toBeNull();
});
