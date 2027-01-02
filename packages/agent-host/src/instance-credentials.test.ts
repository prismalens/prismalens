// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planLaunch } from "./launch.js";

describe("isolated instance credentials", () => {
	it("isolates OpenCode's data and credentials while inheriting host configuration and the Groq key", () => {
		const config = {
			OPENCODE_CONFIG: "/config/opencode.json",
			OPENCODE_CONFIG_DIR: "/config/opencode",
			XDG_CONFIG_HOME: "/config",
			HOME: "/home/operator",
			USERPROFILE: "/home/operator",
			GROQ_API_KEY: "groq",
		};
		const poison = {
			OPENCODE_AUTH_CONTENT: "auth",
			opencode_db: "db",
			Anthropic_Api_Key: "anthropic",
			OPENAI_API_KEY: "openai",
			GEMINI_API_KEY: "gemini",
			GOOGLE_GENERATIVE_AI_API_KEY: "google-generative",
			GOOGLE_API_KEY: "google",
			OPENROUTER_API_KEY: "openrouter",
		};
		const instanceHome = "/instance home";
		const { env } = planLaunch({
			agent: "opencode",
			level: "supervised",
			launch: { command: "opencode" },
			cwd: "/w",
			runDir: "/run",
			instanceHome,
			policy: {
				userSetup: "inherit",
				refuseEnvPrefixes: [],
				floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} },
			},
			hostEnv: { ...config, ...poison, XDG_DATA_HOME: "/host/data" },
		});
		const stripped = new Set(Object.keys(poison).map((key) => key.toUpperCase()));
		expect(Object.keys(env).filter((key) => stripped.has(key.toUpperCase()))).toEqual([]);
		expect(env).toMatchObject({ ...config, XDG_DATA_HOME: join(instanceHome, "data") });
	});

	it("inherits Claude’s lowercase endpoint, keeps the credential stored for the instance, strips every other one, and sets the instance config directory", () => {
		const env = planLaunch({
			agent: "claude-code", level: "supervised", launch: { command: "claude-agent-acp", env: { CLAUDE_CODE_OAUTH_TOKEN: "launch" } },
			cwd: "/w", runDir: "/run", instanceHome: "/instance home",
			policy: { userSetup: "inherit", refuseEnvPrefixes: [], floor: { mode: "allowlist", extraAllow: ["anthropic_base_url"] } },
			hostEnv: { ANTHROPIC_API_KEY: "host", anthropic_base_url: "https://example.com", ANTHROPIC_CONFIG_DIR: "host-config" },
			stored: { anthropic_api_key: "stored" }, overrides: { Claude_Code_Oauth_Refresh_Token: "override" },
		}).env;
		expect(env.anthropic_base_url).toBe("https://example.com");
		expect(Object.keys(env).filter((key) => ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN"].includes(key.toUpperCase()))).toEqual(["anthropic_api_key"]);
		expect(env.anthropic_api_key).toBe("stored");
		expect(env.ANTHROPIC_CONFIG_DIR).toBe(join("/instance home", "anthropic"));
	});

	it("keeps host ANTHROPIC_CUSTOM_HEADERS from an isolated Claude Code instance and passes them to the user's own login", () => {
		const input = {
			agent: "claude-code", level: "supervised", launch: { command: "claude-agent-acp" }, cwd: "/w", runDir: "/run",
			policy: { userSetup: "inherit", refuseEnvPrefixes: [], floor: { mode: "allowlist" } },
			hostEnv: { ANTHROPIC_CUSTOM_HEADERS: "Authorization: Bearer host" },
		} as const;
		const isolated = planLaunch({ ...input, instanceHome: "/instance" }).env;
		expect(Object.keys(isolated).filter((key) => key.toUpperCase() === "ANTHROPIC_CUSTOM_HEADERS")).toEqual([]);
		expect(planLaunch(input).env.ANTHROPIC_CUSTOM_HEADERS).toBe("Authorization: Bearer host");
	});

	it("inherits Codex’s lowercase endpoint and unrelated access token, and strips host keys and the adapter authentication request", () => {
		const env = planLaunch({
			agent: "codex", level: "supervised",
			cwd: "/w", runDir: "/run", instanceHome: "/instance",
			policy: { userSetup: "inherit", refuseEnvPrefixes: [], floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
			hostEnv: { OPENAI_API_KEY: "host", codex_api_key: "host", OpenAI_Access_Token: "other", openai_base_url: "https://example.com", CoDeX_AcCeSs_ToKeN: "host-token" },
			launch: { command: "codex-acp", env: { default_auth_request: "host-auth-request" } },
		}).env;
		expect(env.openai_base_url).toBe("https://example.com");
		expect(Object.keys(env).filter((key) => ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "DEFAULT_AUTH_REQUEST"].includes(key.toUpperCase()))).toEqual([]);
		expect(env.OpenAI_Access_Token).toBe("other");
	});

	it.each([
		{ stored: "OPENAI_API_KEY", request: JSON.stringify({ methodId: "api-key" }) },
		{ stored: "CODEX_API_KEY", request: JSON.stringify({ methodId: "api-key" }) },
		{ stored: "CODEX_ACCESS_TOKEN", request: undefined },
	])("asks Codex to sign in with an API key only when the instance stores one ($stored)", ({ stored, request }) => {
		const env = planLaunch({
			agent: "codex", level: "supervised",
			cwd: "/w", runDir: "/run", instanceHome: "/instance",
			policy: { userSetup: "inherit", refuseEnvPrefixes: [], floor: { mode: "allowlist" } },
			hostEnv: { OPENAI_API_KEY: "host", CODEX_API_KEY: "host" },
			stored: { [stored]: "its-own" },
			launch: { command: "codex-acp" },
		}).env;
		const names = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "DEFAULT_AUTH_REQUEST"];
		expect(Object.fromEntries(names.filter((n) => env[n] !== undefined).map((n) => [n, env[n]]))).toEqual({
			[stored]: "its-own",
			...(request ? { DEFAULT_AUTH_REQUEST: request } : {}),
		});
	});

	it.each([
		{ agent: "claude-code", name: "ANTHROPIC_BASE_URL", command: "claude-agent-acp" },
		{ agent: "codex", name: "OPENAI_BASE_URL", command: "codex-acp" },
	] as const)("inherits the exact host $name for an isolated $agent launch", ({ agent, name, command }) => {
		const url = " https://gateway.example/v1/ ";
		const env = planLaunch({
			agent,
			level: "supervised",
			launch: { command },
			cwd: "/w",
			runDir: "/run",
			instanceHome: "/instance",
			policy: { userSetup: "inherit", refuseEnvPrefixes: [], floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
			hostEnv: { [name]: url },
		}).env;
		expect(env[name]).toBe(url);
	});
});
