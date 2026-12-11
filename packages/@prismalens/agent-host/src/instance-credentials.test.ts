// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planLaunch } from "./launch.js";

describe("isolated instance credentials", () => {
	it("removes case variants from all Claude environment layers and sets the instance config directory", () => {
		const env = planLaunch({
			agent: "claude-code", level: "supervised", launch: { command: "claude-agent-acp", env: { CLAUDE_CODE_OAUTH_TOKEN: "launch" } },
			cwd: "/w", runDir: "/run", instanceHome: "/instance home",
			policy: { userSetup: "inherit", github: "include", refuseEnvPrefixes: [], floor: { mode: "allowlist", extraAllow: ["anthropic_base_url"] } },
			hostEnv: { ANTHROPIC_API_KEY: "host", anthropic_base_url: "https://example.com", ANTHROPIC_CONFIG_DIR: "host-config" },
			stored: { anthropic_api_key: "stored" }, overrides: { Claude_Code_Oauth_Refresh_Token: "override" },
		}).env;
		expect(Object.keys(env).filter((key) => ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN"].includes(key.toUpperCase()))).toEqual([]);
		expect(env.ANTHROPIC_CONFIG_DIR).toBe(join("/instance home", "anthropic"));
	});

	it("removes Codex host keys and the adapter authentication request for an isolated instance", () => {
		const env = planLaunch({
			agent: "codex", level: "supervised", launch: { command: "codex-acp" },
			cwd: "/w", runDir: "/run", instanceHome: "/instance",
			policy: { userSetup: "inherit", github: "include", refuseEnvPrefixes: [], floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
			hostEnv: { OPENAI_API_KEY: "host", codex_api_key: "host", OpenAI_Access_Token: "other", openai_base_url: "https://example.com" },
		}).env;
		expect(Object.keys(env).filter((key) => ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "DEFAULT_AUTH_REQUEST"].includes(key.toUpperCase()))).toEqual([]);
		expect(env.OpenAI_Access_Token).toBe("other");
	});
});
