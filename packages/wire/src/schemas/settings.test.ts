// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AgentEnvVarSchema,
	DISPATCH_CONCURRENCY_DEFAULT,
	HarnessSettingsSchema,
	HarnessStatusSchema,
	LocalDefaultSchema,
	UpdateHarnessSettingsSchema,
} from "./settings.js";
import { effectiveAccess } from "./settings-values.js";

describe("UpdateHarnessSettingsSchema", () => {
	it("parses valid harness and models", () => {
		const parsed = UpdateHarnessSettingsSchema.parse({
			harness: "claude-code",
			models: { "claude-code": "claude-3-5-sonnet" },
		});
		expect(parsed).toEqual({
			harness: "claude-code",
			models: { "claude-code": "claude-3-5-sonnet" },
		});
	});

	it("rejects unknown keys like {harness, model} with strict validation", () => {
		const res = UpdateHarnessSettingsSchema.safeParse({
			harness: "claude-code",
			model: "claude-3-5-sonnet",
		});
		expect(res.success).toBe(false);
	});

	it("accepts null per key and rejects agentModes, runModes, and autoAccessLevels (strict)", () => {
		const parsed = UpdateHarnessSettingsSchema.parse({
			accessLevels: { "claude-code": null },
		});
		expect(parsed).toEqual({
			accessLevels: { "claude-code": null },
		});

		expect(
			UpdateHarnessSettingsSchema.safeParse({
				autoAccessLevels: { copilot: null },
			}).success,
		).toBe(false);
		expect(
			UpdateHarnessSettingsSchema.safeParse({
				agentModes: { "claude-code": "default" },
			}).success,
		).toBe(false);
		expect(
			UpdateHarnessSettingsSchema.safeParse({ runModes: { codex: "plan" } })
				.success,
		).toBe(false);
	});
});

describe("HarnessSettingsSchema", () => {
	it("accepts level maps and strips agentModes, legacy run modes, and autoAccessLevels", () => {
		const raw = {
			harness: "claude-code" as const,
			accessLevels: { "claude-code": "supervised" as const },
			runModes: { codex: "plan" },
			autoAccessLevels: { copilot: "auto" as const },
			autoRunModes: { opencode: "execute" },
			agentModes: { "claude-code": "default" },
		};
		const parsed = HarnessSettingsSchema.parse(raw);
		expect(parsed.accessLevels).toEqual({ "claude-code": "supervised" });
		expect("autoAccessLevels" in parsed).toBe(false);
		expect("agentModes" in parsed).toBe(false);
		expect("runModes" in parsed).toBe(false);
		expect("autoRunModes" in parsed).toBe(false);
	});
});

describe("effectiveAccess precedence", () => {

	it("follows accessLevels -> local.level -> Full access", () => {
		const s = {
			accessLevels: { "claude-code": "auto-edits" as const },
		};
		const local = {
			level: "auto" as const,
			file: "~/.claude/settings.json",
			value: "auto",
		};

		// 1. accessLevels wins over local
		expect(effectiveAccess(s, "claude-code", local)).toEqual({
			level: "auto-edits",
			from: "settings",
		});

		// 2. without accessLevels, local.level wins
		expect(effectiveAccess({}, "claude-code", local)).toEqual({
			level: "auto",
			from: "agent",
		});

		// 3. neither names a level
		expect(effectiveAccess({}, "claude-code", undefined)).toEqual({
			level: "full-access",
			from: "prismalens",
		});

		// 4. the agent's file holds a value no level matches
		expect(
			effectiveAccess({}, "claude-code", {
				level: null,
				file: "~/.claude/settings.json",
				value: "dontAsk",
			}),
		).toEqual({ level: "full-access", from: "prismalens" });
	});

	it("starts at Ask always when the agent's file could not be read, unless Settings names a level", () => {
		const unread = {
			level: null,
			file: "~/.claude/settings.json",
			value: "",
			unread: true as const,
		};
		expect(effectiveAccess({}, "claude-code", unread)).toEqual({
			level: "supervised",
			from: "prismalens",
		});
		expect(
			effectiveAccess(
				{ accessLevels: { "claude-code": "auto" } },
				"claude-code",
				unread,
			),
		).toEqual({ level: "auto", from: "settings" });
	});
});

describe("LocalDefaultSchema", () => {
	it("round-trips full, partial and null records losslessly", () => {
		const full = {
			permission: {
				level: "supervised" as const,
				file: "/etc/claude-code/managed-settings.json",
				value: "manual",
				reason: "managed policy",
			},
		};
		expect(LocalDefaultSchema.parse(full)).toEqual(full);

		const nullable = {
			permission: {
				level: null,
				file: "~/.codex/config.toml",
				value: "auto_edit",
				reason: "cannot run untrusted",
			},
		};
		expect(LocalDefaultSchema.parse(nullable)).toEqual(nullable);

		const allNull = {
			permission: null,
		};
		expect(LocalDefaultSchema.parse(allNull)).toEqual(allNull);
	});
});

describe("HarnessStatusSchema", () => {
	it("reads a status from an API older than envModel as having none", () => {
		const parsed = HarnessStatusSchema.parse({
			id: "claude-code",
			label: "Claude Code",
			binary: "claude",
			installed: true,
			tested: null,
			install: "npm i -g @anthropic-ai/claude-code",
			defaultModel: null,
			modelVia: "acp",
			loginHint: "claude login",
			models: { source: "catalogue", asOf: "2026-10-01", entries: [] },
		});
		expect(parsed.envModel).toBeNull();
		expect(parsed).toMatchObject({ runnable: false, cliBinary: "", configDir: null });
	});
});

describe("agent runtime settings (#907)", () => {
	it("takes runtime fields, null clears, and refuses a bad env name or too many arguments", () => {
		const ok = UpdateHarnessSettingsSchema.parse({
			hiddenModels: { "claude-code": ["opus"] },
			modelOrder: { codex: null },
			binaryPaths: { "claude-code": "/opt/claude/bin/claude", copilot: null },
			configDirs: { codex: "~/.codex-work" },
			env: { "claude-code": { ANTHROPIC_BASE_URL: "https://b.example", OLD: null } },
			localAgent: { command: "/usr/bin/node", args: ["agent.mjs"] },
		});
		expect(ok.env?.["claude-code"]?.OLD).toBeNull();
		expect(UpdateHarnessSettingsSchema.safeParse({ localAgent: null }).success).toBe(true);
		expect(UpdateHarnessSettingsSchema.safeParse({ env: { codex: { "1BAD": "x" } } }).success).toBe(false);
		expect(
			UpdateHarnessSettingsSchema.safeParse({
				localAgent: { command: "/x", args: Array.from({ length: 33 }, () => "a") },
			}).success,
		).toBe(false);
		expect(UpdateHarnessSettingsSchema.safeParse({ binaryPaths: { codex: "  " } }).success).toBe(false);
	});

	it("reads names and states, never values, and whether this caller may edit runtime", () => {
		const envVars = {
			"claude-code": [
				{ name: "ANTHROPIC_API_KEY", state: "env", inEnv: false },
				{ name: "ANTHROPIC_BASE_URL", state: "set", inEnv: true },
				{ name: "OPENROUTER_API_KEY", state: "unset", inEnv: false },
			],
		} as const;
		const parsed = HarnessSettingsSchema.parse({
			harness: "auto",
			envNames: { "claude-code": ["ANTHROPIC_BASE_URL"] },
			canEditRuntime: false,
		});
		expect(parsed.envNames?.["claude-code"]).toEqual(["ANTHROPIC_BASE_URL"]);
		const vars = envVars["claude-code"];
		expect(vars.map((v) => AgentEnvVarSchema.parse(v))).toEqual(vars);
		expect(AgentEnvVarSchema.safeParse({ name: "OPENAI_API_KEY", state: "shown" }).success).toBe(false);
		// A value smuggled in is dropped, never passed on.
		expect(JSON.stringify(AgentEnvVarSchema.parse({ name: "OPENAI_API_KEY", state: "set", value: "sk-1" }))).not.toContain(
			"sk-1",
		);
	});


});

describe("settings an older version stored", () => {
	it("still open, without the two retired rules for scheduled runs", () => {
		expect(HarnessSettingsSchema.parse({ harness: "auto", unattendedTurnMinutes: 30, unattendedGithub: true })).toEqual({ harness: "auto" });
	});
});

describe("runs at once (#1334 L10)", () => {
	it("defaults the total to 5 and takes 1 to 100 for the total and each agent", () => {
		expect(DISPATCH_CONCURRENCY_DEFAULT).toBe(5);
		expect(UpdateHarnessSettingsSchema.parse({ concurrency: { total: 1, perAgent: { "claude-code": 100 } } })).toEqual({
			concurrency: { total: 1, perAgent: { "claude-code": 100 } },
		});
		expect(UpdateHarnessSettingsSchema.parse({ concurrency: { total: null, perAgent: { codex: null } } })).toEqual({
			concurrency: { total: null, perAgent: { codex: null } },
		});
		const low = UpdateHarnessSettingsSchema.safeParse({ concurrency: { total: 0 } });
		const high = UpdateHarnessSettingsSchema.safeParse({ concurrency: { perAgent: { "claude-code": 101 } } });
		expect(low.success).toBe(false);
		expect(high.success).toBe(false);
		expect(low.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
			["concurrency.total", "Too small: expected number to be >=1"],
		]);
		expect(high.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
			["concurrency.perAgent.claude-code", "Too big: expected number to be <=100"],
		]);
	});
});
