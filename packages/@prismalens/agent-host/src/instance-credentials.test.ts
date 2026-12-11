// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planLaunch } from "./launch.js";

describe("isolated instance credentials", () => {
	it("inherits Claude’s lowercase endpoint, strips credentials across environment layers, and sets the instance config directory", () => {
		const env = planLaunch({
			agent: "claude-code", level: "supervised", launch: { command: "claude-agent-acp", env: { CLAUDE_CODE_OAUTH_TOKEN: "launch" } },
			cwd: "/w", runDir: "/run", instanceHome: "/instance home",
			policy: { userSetup: "inherit", github: "include", refuseEnvPrefixes: [], floor: { mode: "allowlist", extraAllow: ["anthropic_base_url"] } },
			hostEnv: { ANTHROPIC_API_KEY: "host", anthropic_base_url: "https://example.com", ANTHROPIC_CONFIG_DIR: "host-config" },
			stored: { anthropic_api_key: "stored" }, overrides: { Claude_Code_Oauth_Refresh_Token: "override" },
		}).env;
		expect(env.anthropic_base_url).toBe("https://example.com");
		expect(Object.keys(env).filter((key) => ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN"].includes(key.toUpperCase()))).toEqual([]);
		expect(env.ANTHROPIC_CONFIG_DIR).toBe(join("/instance home", "anthropic"));
	});

	it("inherits Codex’s lowercase endpoint and unrelated access token, and strips host keys and the adapter authentication request", () => {
		const env = planLaunch({
			agent: "codex", level: "supervised",
			cwd: "/w", runDir: "/run", instanceHome: "/instance",
			policy: { userSetup: "inherit", github: "include", refuseEnvPrefixes: [], floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
			hostEnv: { OPENAI_API_KEY: "host", codex_api_key: "host", OpenAI_Access_Token: "other", openai_base_url: "https://example.com", CoDeX_AcCeSs_ToKeN: "host-token" },
			launch: { command: "codex-acp", env: { default_auth_request: "host-auth-request" } },
		}).env;
		expect(env.openai_base_url).toBe("https://example.com");
		expect(Object.keys(env).filter((key) => ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "DEFAULT_AUTH_REQUEST"].includes(key.toUpperCase()))).toEqual([]);
		expect(env.OpenAI_Access_Token).toBe("other");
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
			policy: { userSetup: "inherit", github: "include", refuseEnvPrefixes: [], floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
			hostEnv: { [name]: url },
		}).env;
		expect(env[name]).toBe(url);
	});
});
