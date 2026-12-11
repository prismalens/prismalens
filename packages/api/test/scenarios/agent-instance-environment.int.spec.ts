// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });
const pl = new ScenarioApp();
beforeAll(async () => { await pl.boot(); }, 60_000);
afterAll(async () => { await pl.dispose(); });

it("two isolated instances of one agent launch with their own config home", async () => {
	const override = join(pl.workspace, "external-config");
	mkdirSync(override);
	await pl.api("/settings/harness", { method: "PATCH", body: { configDirs: { "claude-code": override }, env: { "claude-code": { HARNESS_ENV: "external-value" } }, threadTitles: { enabled: false } } });
	const a = await pl.api<{ id: string; home: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Environment A" } });
	const b = await pl.api<{ id: string; home: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Environment B" } });
	expect(a.home).toBe(join(pl.workspace, "data", "agents", "instances", a.id, "home"));
	expect(b.home).toBe(join(pl.workspace, "data", "agents", "instances", b.id, "home"));
	expect(a.home).not.toBe(b.home);
	const service = await pl.serviceWithRepo("instance-environment");
	async function run(instance?: string) {
		const schedule = await pl.api<{ id: string }>("/schedules", { method: "POST", body: { name: `Environment ${instance ?? "external"}`, serviceId: service.id, runbook: null, brief: "Check environment fake-session:instance-env", recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" }, harness: "claude-code", ...(instance ? { agentInstance: instance } : {}), model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60, repositoryId: null, accessLevel: null, report: true, whenAsks: "decide" } });
		const tick = await pl.api<{ outcome: string }>(`/schedules/${schedule.id}/run`, { method: "POST" });
		expect(tick.outcome).toBe("run_now");
		const detail = await eventually(() => pl.api<{ ticks: Array<{ outcome: string; run: { id: string; status: string } | null }> }>(`/schedules/${schedule.id}`), (d) => d.ticks.some((t) => t.outcome === "run_now" && t.run?.status === "completed"), "environment run", 30_000);
		const started = detail.ticks.find((t) => t.outcome === "run_now")?.run;
		if (!started) throw new Error("environment run missing");
		const events = await pl.api<{ events: unknown[] }>(`/investigations/${started.id}/events?limit=200`);
		const run = await pl.api<{ report?: { fidelity?: { agentInstance?: string } } }>(`/investigations/${started.id}`);
		return { events: JSON.stringify(events), instance: run.report?.fidelity?.agentInstance };
	}
	const first = await run(a.id);
	const second = await run(b.id);
	const external = await run();
	expect(first.events).toContain(`INSTANCE_ENV=${a.home.replaceAll("\\", "\\\\")}|:END`);
	expect(second.events).toContain(`INSTANCE_ENV=${b.home.replaceAll("\\", "\\\\")}|:END`);
	expect(external.events).toContain(`INSTANCE_ENV=${override.replaceAll("\\", "\\\\")}|external-value:END`);
	expect([first.instance, second.instance, external.instance]).toEqual([a.id, b.id, undefined]);
}, 90_000);

