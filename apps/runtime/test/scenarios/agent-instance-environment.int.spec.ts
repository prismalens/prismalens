// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentCommand, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import type { AgentInstance, HarnessesResponse, HarnessProbeResult } from "@prismalens/wire";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/wire/thread-paths";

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
	const project = await pl.projectWithRepo("instance-environment");
	async function run(instance?: string) {
		const schedule = await pl.api<{ id: string }>("/schedules", { method: "POST", body: { name: `Environment ${instance ?? "external"}`, brief: "Check environment fake-session:instance-env", recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" }, harness: "claude-code", ...(instance ? { agentInstance: instance } : {}), model: null, effort: null, missedPolicy: "run_once", catchUpMinutes: 60, repositoryId: project.id, accessLevel: null, report: true } });
		const tick = await pl.api<{ outcome: string }>(`/schedules/${schedule.id}/run`, { method: "POST" });
		expect(tick.outcome).toBe("run_now");
		const detail = await eventually(() => pl.api<{ ticks: Array<{ outcome: string; run: { id: string; status: string } | null }> }>(`/schedules/${schedule.id}`), (d) => d.ticks.some((t) => t.outcome === "run_now" && t.run?.status === "completed"), "environment run", 30_000);
		const started = detail.ticks.find((t) => t.outcome === "run_now")?.run;
		if (!started) throw new Error("environment run missing");
		const events = await pl.api<{ events: unknown[] }>(`${threadPath(started.id)}/events?limit=200`);
		const run = await pl.api<{ agentInstance: string | null }>(`${threadPath(started.id)}`);
		return { events: JSON.stringify(events), instance: run.agentInstance };
	}
	const first = await run(a.id);
	const second = await run(b.id);
	const external = await run();
	expect(first.events).toContain(`INSTANCE_ENV=${a.home.replaceAll("\\", "\\\\")}|:END`);
	expect(second.events).toContain(`INSTANCE_ENV=${b.home.replaceAll("\\", "\\\\")}|:END`);
	expect(external.events).toContain(`INSTANCE_ENV=${override.replaceAll("\\", "\\\\")}|external-value:END`);
	expect([first.instance, second.instance, external.instance]).toEqual([a.id, b.id, null]);
}, 90_000);


it("run defaults use the selected instance's configuration", async () => {
	const external = join(pl.workspace, "access-external");
	mkdirSync(external);
	writeFileSync(join(external, "settings.json"), JSON.stringify({ permissions: { defaultMode: "acceptEdits" } }));
	await pl.api("/settings/harness", { method: "PATCH", body: { configDirs: { "claude-code": external } } });
	const instance = await pl.api<{ id: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Access defaults" } });
	const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
	const app = pl["app"];
	if (!app) throw new Error("scenario app is not running");
	const dispatch = app.get(DispatchService);
	expect((await dispatch.resolveHarness({ harness: "claude-code" })).accessLevel).toBe("auto-edits");
	expect((await dispatch.resolveHarness({ harness: "claude-code", agentInstance: instance.id })).accessLevel).toBe("full-access");
	const run = await pl.api<{ threadId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Explicit access", harness: "claude-code", agentInstance: instance.id, accessLevel: "auto" } });
	const detail = await eventually(() => pl.api<{ status: string; accessLevel: string }>(`${threadPath(run.threadId)}`), (r) => r.status === "completed", "explicit access", 20_000);
	expect(detail.accessLevel).toBe("auto");

	// Neither login lists Accept Edits, so a thread that moves to one takes that login's own default, or the next narrower.
	const { HarnessModelsService } = await import("../../src/agents/harness/harness-models.service.js");
	const models = app.get(HarnessModelsService);
	const checked = models.checked.bind(models);
	const listed = ["default", "bypassPermissions"].map((id) => ({ id, name: id }));
	const spy = vi.spyOn(models, "checked").mockImplementation((id, runtime) => {
		const found = checked(id, runtime) ?? checked("claude-code");
		return found && (id === "claude-code" || id === instance.id) ? { ...found, modes: listed } : checked(id, runtime);
	});
	try {
		const other = await pl.api<{ threadId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: "Move me", harness: "opencode", accessLevel: "auto-edits" } });
		await eventually(() => pl.thread(other.threadId), (r) => r.status === "completed", "the other agent's turn", 20_000);
		const level = async (login: string) =>
			(await pl.api<{ accessLevel: string }>(`${threadPath(other.threadId)}/handoff?harness=claude-code${login}`)).accessLevel;
		expect([await level(""), await level(`&agentInstance=${instance.id}`)]).toEqual(["supervised", "full-access"]);
	} finally {
		spy.mockRestore();
	}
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
			const started = await pl.api<{ threadId: string }>("/threads", {
				method: "POST",
				body: {
					subject: { kind: "none" },
					text: "Check the adapter environment",
					harness: "claude-code",
					...(agentInstance ? { agentInstance } : {}),
				},
			});
			await eventually(
				() => pl.thread(started.threadId),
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

it("launches the scripted OpenCode ACP agent with instance data, inherited config and Groq key, and no host credentials", async () => {
	const recorder = join(pl.workspace, "record-instance-env.cjs");
	copyFileSync(new URL("./support/record-instance-env.cjs", import.meta.url), recorder);
	const adapter = join(pl.workspace, "harness-bin", "opencode");
	const shims = [adapter, adapter + ".cmd"].map((file) => ({
		file,
		script: readFileSync(file, "utf8"),
	}));
	const host = {
		OPENCODE_AUTH_CONTENT: "host-auth",
		opencode_db: "host-db",
		Anthropic_Api_Key: "host-anthropic",
		OPENAI_API_KEY: "host-openai",
		GEMINI_API_KEY: "host-gemini",
		GOOGLE_GENERATIVE_AI_API_KEY: "host-google-generative",
		GOOGLE_API_KEY: "host-google",
		OPENROUTER_API_KEY: "host-openrouter",
		XDG_DATA_HOME: join(pl.workspace, "host-data"),
		OPENCODE_CONFIG_DIR: join(pl.workspace, "host-opencode-config"),
		XDG_CONFIG_HOME: join(pl.workspace, "host-config"),
		GROQ_API_KEY: "host-groq",
	};
	const trace = join(pl.workspace, "instance-env.jsonl");
	try {
		for (const { file, script } of shims) {
			const entry = '"' + process.execPath + '" ';
			if (!script.includes(entry)) throw new Error("Fake OpenCode adapter entry point is missing");
			writeFileSync(file, script.replace(entry, () => entry.trimEnd() + ' --require "' + recorder + '" '));
		}
		for (const [name, value] of Object.entries(host)) vi.stubEnv(name, value);
		writeFileSync(trace, "");
		await pl.api("/settings/harness", {
			method: "PATCH",
			body: { threadTitles: { enabled: false } },
		});
		const instance = await pl.api<AgentInstance>("/settings/agent-instances", {
			method: "POST",
			body: { harness: "opencode", label: "OpenCode environment" },
		});
		const started = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "none" },
				text: "Check the OpenCode adapter environment",
				harness: "opencode",
				agentInstance: instance.id,
			},
		});
		const run = await eventually(
			() => pl.thread(started.threadId),
			(result) => result.status === "completed",
			"OpenCode credential test run",
			20_000,
		);
		expect(run.status).toBe("completed");
		const observed = Array.from(
			new Set(readFileSync(trace, "utf8").trim().split("\n").filter(Boolean)),
			(line) => JSON.parse(line),
		);
		expect(observed).toEqual([{
			XDG_DATA_HOME: join(instance.home, "data"),
			OPENCODE_CONFIG_DIR: host.OPENCODE_CONFIG_DIR,
			XDG_CONFIG_HOME: host.XDG_CONFIG_HOME,
			GROQ_API_KEY: host.GROQ_API_KEY,
		}]);
	} finally {
		for (const { file, script } of shims) writeFileSync(file, script);
		vi.unstubAllEnvs();
	}
});

it("lists the Claude instance endpoint without user info, query or fragment", async () => {
	vi.stubEnv("ANTHROPIC_BASE_URL", "https://user:secret@gateway.example/v1?key=abc#frag");
	try {
		const instance = await pl.api<AgentInstance>("/settings/agent-instances", {
			method: "POST",
			body: { harness: "claude-code", label: "Gateway" },
		});
		const status = await pl.api<HarnessesResponse>("/settings/harnesses");
		expect(status.instances.find((row) => row.id === instance.id)?.endpoint).toEqual({
			name: "ANTHROPIC_BASE_URL",
			url: "https://gateway.example/v1",
		});
	} finally {
		vi.unstubAllEnvs();
	}
});

it("lists isolated Claude and Codex login and logout commands scoped to each instance home", async () => {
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
});
