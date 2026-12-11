// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentCommand, HARNESS_REGISTRY } from "@prismalens/config/harness";
import type { AgentInstance, HarnessesResponse, HarnessProbeResult } from "@prismalens/contracts";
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


it("run defaults use the selected instance's configuration", async () => {
	const external = join(pl.workspace, "access-external");
	mkdirSync(external);
	writeFileSync(join(external, "settings.json"), JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }));
	await pl.api("/settings/harness", { method: "PATCH", body: { configDirs: { "claude-code": external } } });
	const instance = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Access defaults" } });
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	const app = pl["app"];
	if (!app) throw new Error("scenario app is not running");
	const dispatch = app.get(DispatchService);
	expect((await dispatch.resolveHarness({ harness: "claude-code" })).accessLevel).toBe("full-access");
	expect((await dispatch.resolveHarness({ harness: "claude-code", agentInstance: instance.id })).accessLevel).toBe("supervised");
	const run = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Explicit access", harness: "claude-code", agentInstance: instance.id, accessLevel: "auto-edits" } });
	const detail = await eventually(() => pl.api<{ status: string; accessLevel: string }>(`/investigations/${run.investigationId}`), (r) => r.status === "completed", "explicit access", 20_000);
	expect(detail.accessLevel).toBe("auto-edits");
});

it("isolated Claude runs and checks inherit the host endpoint, remove host credentials and use the instance folders while an external run inherits the host API key", async () => {
	const recorder = join(pl.workspace, "record-instance-env.cjs");
	copyFileSync(new URL("./support/record-instance-env.cjs", import.meta.url), recorder);
	const adapter = join(pl.workspace, "harness-bin", "claude-agent-acp");
	const shims = [adapter, adapter + ".cmd"].map((file) => ({
		file,
		script: readFileSync(file, "utf8"),
	}));
	for (const { file, script } of shims) {
		const entry = '"' + process.execPath + '" ';
		if (!script.includes(entry)) throw new Error("Fake Claude adapter entry point is missing");
		writeFileSync(
			file,
			script.replace(entry, () => entry.trimEnd() + ' --require "' + recorder + '" '),
		);
	}
	const trace = join(pl.workspace, "instance-env.jsonl");
	const resetTrace = () => writeFileSync(trace, "");
	const observed = (): Record<string, string>[] =>
		Array.from(new Set(readFileSync(trace, "utf8").trim().split("\n").filter(Boolean)), (line) =>
			JSON.parse(line),
		);
	const hostKey = "host-api-key";
	vi.stubEnv("ANTHROPIC_API_KEY", hostKey);
	const hostEndpoint = "https://host.invalid";
	vi.stubEnv("anthropic_base_url", hostEndpoint);
	vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "host-oauth-token");
	try {
		await pl.api("/settings/harness", {
			method: "PATCH",
			body: { threadTitles: { enabled: false } },
		});
		const instance = await pl.api<AgentInstance>("/settings/agent-instances", {
			method: "POST",
			body: { harness: "claude-code", label: "Credentials" },
		});
		const home = join(pl.workspace, "data", "agents", "instances", instance.id, "home");
		expect(instance.home).toBe(home);
		const isolatedEnv = {
			CLAUDE_CONFIG_DIR: home,
			ANTHROPIC_CONFIG_DIR: join(home, "anthropic"),
			anthropic_base_url: hostEndpoint,
		};
		const run = async (agentInstance?: string) => {
			resetTrace();
			const started = await pl.api<{ investigationId: string }>("/threads", {
				method: "POST",
				body: {
					subject: { kind: "none" },
					text: "Check the adapter environment",
					harness: "claude-code",
					...(agentInstance ? { agentInstance } : {}),
				},
			});
			await eventually(
				() => pl.investigation(started.investigationId),
				(result) => result.status === "completed",
				"credential test run",
				20_000,
			);
			return observed();
		};
		expect.soft(await run(instance.id)).toEqual([isolatedEnv]);
		expect((await run()).map((env) => env.ANTHROPIC_API_KEY)).toEqual([hostKey]);

		resetTrace();
		const check = await pl.api<HarnessProbeResult>("/settings/harness/check", {
			method: "POST",
			body: { id: "claude-code", agentInstance: instance.id },
		});
		expect([check.id, check.agentInstance, check.outcome]).toEqual([
			"claude-code",
			instance.id,
			"answers-acp",
		]);
		expect.soft(observed()).toEqual([isolatedEnv]);
	} finally {
		for (const { file, script } of shims) writeFileSync(file, script);
		vi.unstubAllEnvs();
	}
});

it.each([
	{ harness: "claude-code", name: "ANTHROPIC_BASE_URL", url: "https://claude.example/anthropic" },
	{ harness: "codex", name: "OPENAI_BASE_URL", url: "https://codex.example/v1" },
] as const)("lists the trimmed host $name for a $harness instance and returns null when it is unset", async ({ harness, name, url }) => {
	const instance = await pl.api<AgentInstance>("/settings/agent-instances", {
		method: "POST",
		body: { harness, label: "Endpoint status" },
	});
	const endpoint = async () => {
		const status = await pl.api<HarnessesResponse>("/settings/harnesses");
		return status.instances.find((row) => row.id === instance.id)?.endpoint;
	};
	try {
		vi.stubEnv(name, `  ${url}  `);
		expect.soft(await endpoint()).toEqual({ name, url });
		vi.stubEnv(name, undefined);
		expect.soft(await endpoint()).toBeNull();
	} finally {
		vi.unstubAllEnvs();
	}
});

it("lists isolated Claude and Codex login and logout commands in their own homes without removing host endpoints, while a saved Claude config directory hides only external sign-in", async () => {
	const externalHome = join(pl.workspace, "saved-claude-config");
	mkdirSync(externalHome);
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { env: { "claude-code": { ANTHROPIC_API_KEY: "saved-api-key" } } },
	});
	// The Settings API reserves config directory names, so restore the legacy row (#1171).
	const { CredentialsService } = await import("../../src/modules/integrations/crypto/credentials.service.js");
	const credentials = pl.resolve<InstanceType<typeof CredentialsService>>(CredentialsService);
	if (!credentials) throw new Error("Credentials service is missing");
	const { setting } = await pl.prisma();
	const where = { key: "HARNESS_ENV" };
	const saved = await setting.findUniqueOrThrow({ where });
	const env = JSON.parse(saved.value) as Record<string, Record<string, string>>;
	env["claude-code"].claude_config_dir = credentials.encryptToBase64(externalHome);
	await setting.update({ where, data: { value: JSON.stringify(env) } });
	const create = (harness: "claude-code" | "codex") =>
		pl.api<AgentInstance>("/settings/agent-instances", {
			method: "POST",
			body: { harness, label: "Independent login" },
		});
	const claude = await create("claude-code");
	const codex = await create("codex");
	const status = await pl.api<HarnessesResponse>("/settings/harnesses");
	const commands = (id: string) => {
		const instance = status.instances.find((row) => row.id === id);
		return { signIn: instance?.signIn, signOut: instance?.signOut };
	};
	const expected = (instance: AgentInstance, login: string[], logout: string[]) => {
		const row = HARNESS_REGISTRY[instance.harness];
		const opts = { platform: process.platform, instanceHome: instance.home };
		return {
			signIn: { command: agentCommand(row, login, opts) },
			signOut: { command: agentCommand(row, logout, opts) },
		};
	};
	expect(commands(claude.id)).toEqual(expected(claude, ["auth", "login"], ["auth", "logout"]));
	expect(commands(codex.id)).toEqual(expected(codex, ["login"], ["logout"]));
	const claudeCommands = commands(claude.id);
	const codexCommands = commands(codex.id);
	expect.soft(claudeCommands.signIn?.command).not.toContain("ANTHROPIC_BASE_URL");
	expect.soft(claudeCommands.signOut?.command).not.toContain("ANTHROPIC_BASE_URL");
	expect.soft(codexCommands.signIn?.command).not.toContain("OPENAI_BASE_URL");
	expect.soft(codexCommands.signOut?.command).not.toContain("OPENAI_BASE_URL");
	const external = status.harnesses.find((row) => row.id === "claude-code");
	expect(external?.envVars.find(({ name }) => name === "ANTHROPIC_API_KEY")?.state).toBe("set");
	expect(external?.envVars.find(({ name }) => name === "claude_config_dir")?.state).toBe("set");
	expect(external?.signIn).toBeNull();
});
