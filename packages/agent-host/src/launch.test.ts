// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { runFileAgent } from "./__fixtures__/run-file-agent.js";
import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentHostError } from "./errors.js";
import {
	AGENT_REGISTRY,
	claudeCleanIsolation,
	claudeProbeIsolation,
	codexProbeIsolation,
	GATEWAY_RUN_FILE,
	type Isolation,
	opencodeProbeIsolation,
} from "./registry/index.js";
import {
	GITHUB_TOKEN_VARS,
	hostNameReaches,
	instanceSideEnv,
	type LaunchPolicy,
	type PlanLaunchInput,
	planLaunch,
	SAFE_ENV_ALLOWLIST,
	writeLaunchFiles,
} from "./launch.js";
import { opencodeSessionRules } from "./registry/opencode.js";

const POLICY: LaunchPolicy = {
	userSetup: "inherit",
	refuseEnvPrefixes: ["PRISMALENS_"],
};

const HOST = {
	PATH: process.env.PATH,
	HOME: "/home/u",
	ENCRYPTION_KEY: "secret",
	OLLAMA_API_KEY: "secret",
	ANTHROPIC_API_KEY: "host-key",
	OPENAI_API_KEY: "host-openai",
	PRISMALENS_DB: "x",
	GH_TOKEN: "ghp",
	GITHUB_TOKEN: "ghs",
	GH_ENTERPRISE_TOKEN: "ghe",
	GITHUB_ENTERPRISE_TOKEN: "ghe2",
	RANDOM_HOST_VAR: "nope",
};

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function plan(over: Partial<PlanLaunchInput> = {}) {
	return planLaunch({
		agent: "claude-code",
		level: "supervised",
		policy: POLICY,
		launch: { command: "claude-agent-acp" },
		cwd: "/w",
		runDir: "/run",
		hostEnv: HOST,
		...over,
	});
}

describe("hostNameReaches", () => {
	it("applies both environment floors and refuses PrismaLens variables under either floor", () => {
		const inherited: LaunchPolicy = {
			...POLICY,
			floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} },
		};
		const strict: LaunchPolicy = {
			...POLICY,
			floor: { mode: "allowlist", extraAllow: ["PRISMALENS_X_API_KEY"] },
		};
		expect(hostNameReaches(inherited, "GROQ_API_KEY")).toBe(true);
		expect(hostNameReaches(inherited, "PRISMALENS_X_API_KEY")).toBe(false);
		expect(hostNameReaches(strict, "GROQ_API_KEY")).toBe(false);
		expect(hostNameReaches(strict, "PRISMALENS_X_API_KEY")).toBe(false);
		expect(hostNameReaches(strict, "PATH")).toBe(true);
	});
});

describe("instanceSideEnv", () => {
	it.each([
		{
			floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} },
			expectedKeys: { GROQ_API_KEY: "host-groq" },
		},
		{
			floor: { mode: "allowlist", extraAllow: ["anthropic_api_key", "OPENCODE_AUTH_CONTENT"] },
			expectedKeys: {},
		},
	] satisfies { floor: LaunchPolicy["floor"]; expectedKeys: Record<string, string> }[])(
		"applies the $floor.mode floor, clears credentials regardless of case and sets instance folders",
		({ floor, expectedKeys }) => {
			const home = join("instances", "work", "home");
			expect(
				instanceSideEnv(AGENT_REGISTRY.opencode, home, { ...POLICY, floor }, {
					PATH: "/bin",
					OPENCODE_AUTH_CONTENT: "host-auth",
					anthropic_api_key: "host-anthropic",
					PRISMALENS_X: "private",
					XDG_DATA_HOME: "/host-data",
					GROQ_API_KEY: "host-groq",
				}),
			).toEqual({ PATH: "/bin", XDG_DATA_HOME: join(home, "data"), ...expectedKeys });
		},
	);
});

describe("planLaunch env", () => {
	it("keeps GEMINI_CLI_HOME for Gemini CLI on the local agent under the allowlist floor", () => {
		const { env } = plan({
			agent: "local",
			launch: { command: "gemini", args: ["--acp"] },
			policy: { ...POLICY, floor: { mode: "allowlist" } },
			hostEnv: { ...HOST, GEMINI_CLI_HOME: "/g" },
		});
		expect(env.GEMINI_CLI_HOME).toBe("/g");
	});
	it.each([
		{ agent: "claude-code", name: "CLAUDE_CONFIG_DIR" },
		{ agent: "codex", name: "CODEX_HOME" },
		{ agent: "copilot", name: "COPILOT_HOME" },
		{ agent: "antigravity", name: "GEMINI_HOME" },
		{ agent: "grok", name: "GROK_HOME" },
		{ agent: "opencode", name: "OPENCODE_DB" },
		{ agent: "opencode", name: "XDG_DATA_HOME" },
	] as const)("keeps the host $name for $agent under the allowlist floor", ({ agent, name }) => {
		const value = `/elsewhere/${name}`;
		const { env } = plan({
			agent,
			launch: { command: agent },
			policy: { ...POLICY, floor: { mode: "allowlist" } },
			hostEnv: { ...HOST, [name]: value },
		});
		expect(env[name]).toBe(value);
	});

	it.each([
		{ agent: "codex", name: "OPENAI_BASE_URL" },
		{ agent: "claude-code", name: "ANTHROPIC_BASE_URL" },
	] as const)("keeps the host $name for an isolated $agent under the allowlist floor", ({ agent, name }) => {
		const url = "https://gateway.example/v1";
		const { env } = plan({
			agent,
			launch: { command: agent },
			instanceHome: "/instances/work/home",
			policy: { ...POLICY, floor: { mode: "allowlist" } },
			hostEnv: { ...HOST, [name]: url },
		});
		expect(env[name]).toBe(url);
	});

	it("lets no host variable outside the floor, the row's keys or extraAllow reach the child", () => {
		const env = plan({
			policy: { ...POLICY, floor: { mode: "allowlist", extraAllow: ["RANDOM_HOST_VAR"] } },
		}).env;
		const allowed = new Set<string>([
			...SAFE_ENV_ALLOWLIST,
			"RANDOM_HOST_VAR",
			"ANTHROPIC_API_KEY",
		]);
		for (const key of Object.keys(HOST))
			if (key in env) expect(allowed.has(key), key).toBe(true);
		expect(env.ENCRYPTION_KEY).toBeUndefined();
		expect(env.OPENAI_API_KEY).toBeUndefined();
		expect(env.RANDOM_HOST_VAR).toBe("nope");
		expect(plan().env.RANDOM_HOST_VAR).toBeUndefined();
	});

	it("drops a refuseEnvPrefixes name even from the overrides and stored values", () => {
		const env = plan({
			stored: { PRISMALENS_STORED: "1" },
			overrides: { PRISMALENS_SECRET: "1", KEEP_ME: "1" },
		}).env;
		expect(env.PRISMALENS_SECRET).toBeUndefined();
		expect(env.PRISMALENS_STORED).toBeUndefined();
		expect(env.KEEP_ME).toBe("1");
	});

	it("throws unsafe-gateway-url for a plain-http ANTHROPIC_BASE_URL that isn't loopback", () => {
		const run = () => plan({ hostEnv: { ...HOST, ANTHROPIC_BASE_URL: "http://gw.example" } });
		expect(run).toThrow(AgentHostError);
		try {
			run();
		} catch (e) {
			expect((e as AgentHostError).code).toBe("unsafe-gateway-url");
		}
		expect(plan({ stored: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8080" } }).env.ANTHROPIC_BASE_URL).toBe(
			"http://127.0.0.1:8080",
		);
	});

	it("holds a row to a host gateway URL only when it reads ANTHROPIC_BASE_URL or the user stored one", () => {
		const hostEnv = { ...HOST, ANTHROPIC_BASE_URL: "http://gw.lan:4000" };
		const floor = { mode: "inherit-minus-own-secrets", ownSecrets: {} } as const;
		const policy = { ...POLICY, floor };
		expect(() => plan({ agent: "codex", launch: { command: "codex-acp" }, policy, hostEnv })).not.toThrow();
		expect(() => plan({ policy, hostEnv })).toThrow(/ANTHROPIC_BASE_URL/);
		expect(() =>
			plan({
				agent: "codex",
				launch: { command: "codex-acp" },
				policy,
				hostEnv,
				stored: { ANTHROPIC_BASE_URL: "http://gw.lan:4000" },
			}),
		).toThrow(/ANTHROPIC_BASE_URL/);
	});

	it("layers floor, row keys, stored values, then overrides, last wins", () => {
		const p = plan({
			hostEnv: { ...HOST, HOME: "/host-home" },
			stored: { ANTHROPIC_API_KEY: "stored-key", HOME: "/stored-home" },
			overrides: { HOME: "/override-home" },
		});
		expect(p.env.ANTHROPIC_API_KEY).toBe("stored-key");
		expect(p.env.HOME).toBe("/override-home");
		expect(p.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
	});

	it.each([
		["a gateway from the host", { hostEnv: { ...HOST, ANTHROPIC_BASE_URL: "https://gw.example.com" } }, "0"],
		["a stored custom URL", { stored: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8080" } }, "0"],
		["Anthropic's own host", { hostEnv: { ...HOST, ANTHROPIC_BASE_URL: "https://api.anthropic.com" } }, undefined],
		["no base URL", {}, undefined],
		["a gateway only in overrides", { overrides: { ANTHROPIC_BASE_URL: "https://gw.example.com" } }, "0"],
		[
			"Anthropic's host in overrides over a host gateway",
			{
				hostEnv: { ...HOST, ANTHROPIC_BASE_URL: "https://gw.example.com" },
				overrides: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" },
			},
			undefined,
		],
		[
			"a gateway whose name the policy refuses",
			{
				hostEnv: { ...HOST, ANTHROPIC_BASE_URL: "https://gw.example.com" },
				policy: { ...POLICY, refuseEnvNames: ["ANTHROPIC_BASE_URL"] },
			},
			undefined,
		],
	] as const)("sets CLAUDE_CODE_AUTO_MODE_SERVER for claude-code only behind a gateway: %s", (_name, over, want) => {
		expect(plan(over).env.CLAUDE_CODE_AUTO_MODE_SERVER).toBe(want);
	});

	describe("on Windows, where env names ignore case", () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		beforeEach(() => {
			Object.defineProperty(process, "platform", { value: "win32" });
		});
		afterEach(() => {
			if (platform) Object.defineProperty(process, "platform", platform);
		});

		it("sees a gateway an override names anthropic_base_url", () => {
			const p = plan({ overrides: { anthropic_base_url: "https://gw.example.com" } });
			expect(p.env.CLAUDE_CODE_AUTO_MODE_SERVER).toBe("0");
		});

		it("holds a lowercase anthropic_base_url to the https rule", () => {
			expect(() => plan({ overrides: { anthropic_base_url: "http://gw.lan:4000" } })).toThrow(
				/ANTHROPIC_BASE_URL must be https/,
			);
		});
	});

	it.each([
		["nobody set it", {}, "1"],
		["the host set 0", { hostEnv: { ...HOST, CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "0" } }, "0"],
		["the user stored 0", { stored: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "0" } }, "0"],
		["an override set 0", { overrides: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "0" } }, "0"],
	] as const)("turns Claude Code's gateway model discovery on unless the user chose: %s", (_name, over, want) => {
		expect(plan(over).env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY).toBe(want);
	});

	it("passes the host's gateway discovery timeout and custom headers to Claude Code", () => {
		const p = plan({
			hostEnv: {
				...HOST,
				CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS: "9000",
				ANTHROPIC_CUSTOM_HEADERS: "x-team: blue",
			},
		});
		expect(p.env.CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS).toBe("9000");
		expect(p.env.ANTHROPIC_CUSTOM_HEADERS).toBe("x-team: blue");
	});

	it("lets a stored CLAUDE_CODE_AUTO_MODE_SERVER reach Claude Code under Anthropic's own host", () => {
		expect(plan({ stored: { CLAUDE_CODE_AUTO_MODE_SERVER: "0" } }).env.CLAUDE_CODE_AUTO_MODE_SERVER).toBe("0");
	});

	it("reports each variable as Not set, Key set or From environment", () => {
		const p = plan({ stored: { ANTHROPIC_AUTH_TOKEN: "t" } });
		expect(p.envState.ANTHROPIC_AUTH_TOKEN).toBe("key-set");
		expect(p.envState.ANTHROPIC_API_KEY).toBe("from-environment");
		expect(p.envState.ANTHROPIC_MODEL).toBe("not-set");
		expect(p.envState.CLAUDE_CONFIG_DIR).toBe("not-set");
	});

	it("inherit-minus-own-secrets passes the host env except the product's own secrets", () => {
		const env = plan({
			policy: {
				...POLICY,
				floor: {
					mode: "inherit-minus-own-secrets",
					ownSecrets: { names: ["ENCRYPTION_KEY", "OLLAMA_API_KEY"], prefixes: ["PRISMALENS_"] },
				},
			},
		}).env;
		expect(env.RANDOM_HOST_VAR).toBe("nope");
		expect(env.OPENAI_API_KEY).toBe("host-openai");
		expect(env.ENCRYPTION_KEY).toBeUndefined();
		expect(env.PRISMALENS_DB).toBeUndefined();
	});

	it("drops the product's own secrets even when a later layer sets them", () => {
		const env = plan({
			policy: {
				...POLICY,
				floor: { mode: "inherit-minus-own-secrets", ownSecrets: { names: ["ENCRYPTION_KEY"], prefixes: ["PRISMALENS_"] } },
			},
			stored: { ENCRYPTION_KEY: "stored" },
			overrides: { PRISMALENS_DB: "override" },
		}).env;
		expect(env.ENCRYPTION_KEY).toBeUndefined();
		expect(env.PRISMALENS_DB).toBeUndefined();
	});

	it("drops a refuseEnvNames name from a stored value under the allowlist floor", () => {
		const env = plan({
			policy: { ...POLICY, floor: { mode: "allowlist" }, refuseEnvNames: ["ENCRYPTION_KEY"] },
			stored: { ENCRYPTION_KEY: "stored", OTHER: "kept" },
		}).env;
		expect(env.ENCRYPTION_KEY).toBeUndefined();
		expect(env.OTHER).toBe("kept");
	});

	it("drops an own secret whatever its case, as Windows would read it", () => {
		const env = plan({
			policy: {
				...POLICY,
				floor: { mode: "inherit-minus-own-secrets", ownSecrets: { names: ["ENCRYPTION_KEY"], prefixes: ["PRISMALENS_"] } },
			},
			hostEnv: { ...HOST, prismalens_auth_secret: "host", encryption_key: "host" },
			stored: { Prismalens_Db: "stored" },
		}).env;
		expect(env.prismalens_auth_secret).toBeUndefined();
		expect(env.encryption_key).toBeUndefined();
		expect(env.Prismalens_Db).toBeUndefined();
	});

	it("on Windows a stored value replaces a host variable spelled in another case", () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			const env = plan({
				policy: { ...POLICY, floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
				hostEnv: { ...HOST, my_var: "from-host" },
				stored: { MY_VAR: "from-settings" },
			}).env;
			expect(env.my_var).toBeUndefined();
			expect(env.MY_VAR).toBe("from-settings");
		} finally {
			if (platform) Object.defineProperty(process, "platform", platform);
		}
	});

	it("refuses a userSetup with no rows yet", () => {
		expect(() => plan({ policy: { ...POLICY, userSetup: "supplied" } })).toThrow(/user-setup|supplied/);
	});
});

describe("launch files", () => {
	it("starts OpenCode's own server on loopback with the level's session rules, and leaves the user's OPENCODE_CONFIG_DIR alone", () => {
		const runDir = mkdtempSync(join(tmpdir(), "ah-launch-"));
		dirs.push(runDir);
		const p = planLaunch({
			agent: "opencode",
			level: "auto-edits",
			policy: { ...POLICY, floor: { mode: "inherit-minus-own-secrets", ownSecrets: {} } },
			launch: { command: "opencode" },
			cwd: "/w",
			runDir,
			hostEnv: { ...HOST, OPENCODE_CONFIG_DIR: "/home/u/my-opencode" },
			permissionServer: { port: 41234, password: "pw-1" },
		});
		writeLaunchFiles(p);
		expect(existsSync(join(runDir, "config", "opencode.json"))).toBe(false);
		const json = JSON.parse(p.env.OPENCODE_CONFIG_CONTENT as string);
		expect(json.share).toBe("disabled");
		expect(json.permission).toBeUndefined();
		expect(p.env.OPENCODE_CONFIG_DIR).toBe("/home/u/my-opencode");
		expect(p.env.OPENCODE_SERVER_PASSWORD).toBe("pw-1");
		expect(p.args).toEqual(["acp", "--hostname", "127.0.0.1", "--port", "41234"]);
		expect(p.sessionRules).toEqual({
			url: "http://127.0.0.1:41234",
			username: "opencode",
			password: "pw-1",
			rules: opencodeSessionRules("auto-edits", {}),
			limitReasons: ["free_tier_limit", "account_rate_limit"],
		});
		expect(p.cwd).toBe("/w");
		expect(p.level?.mode).toEqual({ id: "build", name: "Build" });
	});

	it("merges the run's OpenCode config over an OPENCODE_CONFIG_CONTENT the user set, and refuses one that isn't a JSON object", () => {
		const user = { model: "mine/m", permission: { bash: { "rm *": "deny" } } };
		const p = plan({
			agent: "opencode",
			level: "supervised",
			launch: { command: "opencode" },
			stored: { OPENCODE_CONFIG_CONTENT: JSON.stringify(user) },
		});
		const json = JSON.parse(p.env.OPENCODE_CONFIG_CONTENT as string);
		expect(json.model).toBe("mine/m");
		expect(json.permission).toEqual(user.permission);
		expect(json.agent).toBeUndefined();
		expect(json.share).toBe("disabled");
		expect(() =>
			plan({ agent: "opencode", launch: { command: "opencode" }, stored: { OPENCODE_CONFIG_CONTENT: "{ model: x" } }),
		).toThrow(/OPENCODE_CONFIG_CONTENT/);
	});

	function gatewayRunFile() {
		const runDir = mkdtempSync(join(tmpdir(), "ah-launch-"));
		dirs.push(runDir);
		const gateway = { url: "http://127.0.0.1:9/mcp", token: "bearer-tok", name: "prismalens-run1" };
		const p = planLaunch({
			agent: runFileAgent.id,
			descriptor: runFileAgent,
			level: "supervised",
			policy: POLICY,
			launch: { command: runFileAgent.binary },
			cwd: "/w",
			runDir,
			hostEnv: HOST,
			gateway,
		});
		const file = join(runDir, "config", GATEWAY_RUN_FILE);
		writeLaunchFiles(p);
		return { p, file, gateway, runDir };
	}

	it("points the test agent at the gateway run file with the run bearer (#848)", () => {
		const { p, file, gateway } = gatewayRunFile();
		expect(p.args).toEqual(["--acp", "--mcp-config", file]);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
			mcpServers: {
				"prismalens-run1": {
					type: "http",
					url: gateway.url,
					headers: { Authorization: "Bearer bearer-tok" },
				},
			},
		});
	});

	it.skipIf(process.platform === "win32")("writes the gateway run file and its directory owner-only (#848)", () => {
		const { file, runDir } = gatewayRunFile();
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(statSync(join(runDir, "config")).mode & 0o777).toBe(0o700);
	});

	it("writes shared servers into the run file beside the gateway as env references, with their values in the child env only (#1180 §3.3)", () => {
		const runDir = mkdtempSync(join(tmpdir(), "ah-runfile-"));
		dirs.push(runDir);
		const runFile = {
			servers: { "pl-docs": { command: "/bin/docs", args: ["--key", "${PL_SV_DOCS_1}"], env: { TOKEN: "${PL_SV_DOCS_2}" } } },
			env: { PL_SV_DOCS_1: "arg-value-1", PL_SV_DOCS_2: "env-value-2" },
		};
		const base = { agent: runFileAgent.id, descriptor: runFileAgent, level: "supervised" as const, policy: POLICY, launch: { command: runFileAgent.binary }, cwd: "/w", runDir, hostEnv: HOST };
		expect(planLaunch(base).args).toEqual(["--acp"]);
		const p = planLaunch({ ...base, runFile, gateway: { url: "http://127.0.0.1:9/mcp", token: "bearer-tok", name: "prismalens-run1" } });
		const file = join(runDir, "config", GATEWAY_RUN_FILE);
		expect(p.args).toEqual(["--acp", "--mcp-config", file]);
		expect([p.env.PL_SV_DOCS_1, p.env.PL_SV_DOCS_2]).toEqual(["arg-value-1", "env-value-2"]);
		writeLaunchFiles(p);
		const text = readFileSync(file, "utf8");
		expect(Object.keys(JSON.parse(text).mcpServers)).toEqual(["pl-docs", "prismalens-run1"]);
		expect(JSON.parse(text).mcpServers["pl-docs"]).toEqual(runFile.servers["pl-docs"]);
		expect([text.includes("arg-value-1"), text.includes("env-value-2")]).toEqual([false, false]);
		const alone = planLaunch({ ...base, runFile });
		expect([alone.args, Object.keys(JSON.parse(alone.files[file] ?? "{}").mcpServers)]).toEqual([["--acp", "--mcp-config", file], ["pl-docs"]]);
		const other = planLaunch({ ...base, agent: "codex", descriptor: undefined, launch: { command: "codex-acp" }, runFile });
		expect([other.env.PL_SV_DOCS_1, other.runEnv.runFileServers]).toEqual([undefined, undefined]);
	});

	it("gives the gateway only to a row with gatewayDelivery", () => {
		const gateway = { url: "http://127.0.0.1:9/mcp", token: "t", name: "n" };
		const p = plan({ gateway });
		expect(p.runEnv.gateway).toBeUndefined();
		expect(Object.keys(p.files)).toEqual([]);
	});
});

// Node refuses to spawn a .cmd without a shell only on Windows; elsewhere npm writes no .cmd shim.
describe.skipIf(process.platform !== "win32")("a companion behind an npm .cmd shim (#1013)", () => {
	it("hands the adapter the .exe the shim runs, which spawns without a shell", () => {
		const dir = mkdtempSync(join(tmpdir(), "ah-shim-"));
		try {
			const exe = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
			mkdirSync(dirname(exe), { recursive: true });
			copyFileSync(process.execPath, exe);
			const shim = join(dir, "claude.cmd");
			writeFileSync(
				shim,
				'@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n',
			);
			expect(spawnSync(shim, ["-e", ""]).error?.message).toMatch(/EINVAL/);
			const p = planLaunch({
				agent: "claude-code",
				policy: POLICY,
				launch: { command: "claude-agent-acp", shipped: true, companionPath: shim },
				cwd: dir,
				runDir: join(dir, "run"),
				hostEnv: HOST,
			});
			expect(p.env.CLAUDE_CODE_EXECUTABLE).toBe(exe);
			const ran = spawnSync(p.env.CLAUDE_CODE_EXECUTABLE as string, ["-e", "process.stdout.write('ok')"], {
				encoding: "utf8",
			});
			expect(ran.error).toBeUndefined();
			expect(ran.stdout).toBe("ok");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("planLaunch of a managed copy, external or isolated", () => {
	const rows = [
		{ agent: "claude-code", key: "ANTHROPIC_API_KEY", home: "CLAUDE_CONFIG_DIR" },
		{ agent: "codex", key: "CODEX_API_KEY", home: "CODEX_HOME" },
		{ agent: "opencode", key: "OPENAI_API_KEY", home: "XDG_DATA_HOME" },
	] as const;
	const launch = { command: "/managed/agent", args: ["serve"], env: {}, shipped: false };

	it.each(rows)("$agent external: no home variable, and the stored API key reaches it", ({ agent, key }) => {
		const p = plan({ agent, launch, hostEnv: { PATH: "/bin" }, stored: { [key]: "stored-key" } });
		expect(p.env[key]).toBe("stored-key");
		expect(p.env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
		expect(p.env).not.toHaveProperty("CODEX_HOME");
		expect(p.env).not.toHaveProperty("XDG_DATA_HOME");
	});

	it.each(rows.slice(0, 2))("$agent isolated: keeps the $home the caller stored", ({ agent, home }) => {
		const p = plan({ agent, launch, hostEnv: { PATH: "/bin" }, instanceHome: "/instance", stored: { [home]: "/instance" } });
		expect(p.env[home]).toBe("/instance");
	});

	it("opencode isolated: sets XDG_DATA_HOME under the instance home", () => {
		const p = plan({ agent: "opencode", launch, hostEnv: { PATH: "/bin" }, instanceHome: "/instance" });
		expect(p.env.XDG_DATA_HOME).toBe(join("/instance", "data"));
	});
});

describe("planLaunch sub-agent limits (#1024 spec B)", () => {
	it("Given depth and concurrency, Then Claude Code gets its two env keys and nothing is set when they are unset", () => {
		const env = plan({ subagents: { depth: 2, concurrency: 3 } }).env;
		expect(env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBe("2");
		expect(env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBe("3");
		const unset = plan().env;
		expect(unset.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBeUndefined();
		expect(unset.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBeUndefined();
	});

	it("Given a CODEX_CONFIG the user stored, Then Codex's agents keys merge into it", () => {
		const env = plan({
			agent: "codex",
			launch: { command: "codex-acp" },
			stored: { CODEX_CONFIG: JSON.stringify({ model: "gpt-x", agents: { other: 1 } }) },
			subagents: { depth: 1, concurrency: 4 },
		}).env;
		expect(JSON.parse(env.CODEX_CONFIG ?? "{}")).toEqual({
			model: "gpt-x",
			agents: { other: 1, max_depth: 1, max_threads: 4 },
		});
	});

	it("Given depth and concurrency, Then OpenCode gets experimental.subagent_depth in its inline config and no concurrency key", () => {
		const p = plan({
			agent: "opencode",
			launch: { command: "opencode" },
			subagents: { depth: 2, concurrency: 5 },
		});
		const config = JSON.parse(p.env.OPENCODE_CONFIG_CONTENT ?? "{}");
		expect(config.experimental).toMatchObject({ subagent_depth: 2, continue_loop_on_deny: true });
		expect(JSON.stringify(config)).not.toContain("5");
	});

	it("Given an agent with no keys, Then the limits change nothing", () => {
		const base = plan({ agent: "copilot", launch: { command: "copilot" } });
		const limited = plan({
			agent: "copilot",
			launch: { command: "copilot" },
			subagents: { depth: 2, concurrency: 2 },
		});
		expect(limited.env).toEqual(base.env);
		expect(limited.files).toEqual(base.files);
	});
});

describe("planLaunch isolation (#1180 R1, §3.4)", () => {
	const host = (files: Record<string, string> = {}) => ({
		platform: "linux",
		home: "/home/u",
		read: (path: string) => files[path] ?? null,
	});
	const isolated = (
		agent: PlanLaunchInput["agent"],
		use: Isolation,
		over: Partial<PlanLaunchInput> = {},
	) =>
		plan({
			agent,
			level: undefined,
			launch: { command: agent },
			isolation: [{ use, mcp: ["user-srv", "repo srv"] }],
			isolationHost: host(),
			...over,
		});
	const options = (p: { sessionMeta?: Record<string, unknown> }) =>
		(p.sessionMeta?.claudeCode as { options: Record<string, unknown> }).options;

	it("Claude Code check: strictMcpConfig and disableAllHooks merged into its options, and claude.ai connectors off", () => {
		const p = isolated("claude-code", claudeProbeIsolation);
		expect(p.sessionMeta).toEqual({
			claudeCode: {
				options: {
					settingSources: ["user", "project", "local"],
					disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
					perTaskStopAffordance: false,
					mcpServersDelivery: "argv",
					settingsDelivery: "argv",
					askWhenAutoModeCannotCheck: false,
					strictMcpConfig: true,
					settings: { disableAllHooks: true },
				},
			},
		});
		expect(p.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
		expect(p.args).toEqual([]);
	});

	it("Claude Code check: a managed-mcp.json with mcpServers leaves strictMcpConfig out; one that does not parse keeps it", () => {
		const managed = "/etc/claude-code/managed-mcp.json";
		const valid = isolated("claude-code", claudeProbeIsolation, {
			isolationHost: host({ [managed]: '{"mcpServers":{"corp":{}}}' }),
		});
		expect("strictMcpConfig" in options(valid)).toBe(false);
		expect(options(valid).settings).toEqual({ disableAllHooks: true });
		const broken = isolated("claude-code", claudeProbeIsolation, {
			isolationHost: host({ [managed]: "{not json" }),
		});
		expect(options(broken).strictMcpConfig).toBe(true);
	});

	it("Codex check: CODEX_CONFIG holds hooks and plugins off and each found server off, merged into the user's own", () => {
		const p = isolated("codex", codexProbeIsolation, {
			stored: { CODEX_CONFIG: '{"model":"gpt-x","features":{"web":true}}' },
		});
		expect(JSON.parse(p.env.CODEX_CONFIG as string)).toEqual({
			model: "gpt-x",
			features: { web: true, hooks: false, plugins: false },
			mcp_servers: {
				"user-srv": { enabled: false },
				"repo srv": { enabled: false },
			},
		});
	});

	it("an empty mcp list turns no server off by name and keeps hooks and plugins off", () => {
		const p = isolated("codex", codexProbeIsolation, {
			isolation: [{ use: codexProbeIsolation, mcp: [] }],
		});
		expect(JSON.parse(p.env.CODEX_CONFIG as string)).toEqual({
			features: { hooks: false, plugins: false },
		});
	});

	it("OpenCode check on a 1.x that honours OPENCODE_PURE: OPENCODE_PURE and each found server off in its inline config", () => {
		const p = isolated("opencode", opencodeProbeIsolation, {
			agentVersion: "1.20.0",
		});
		expect(p.env.OPENCODE_PURE).toBe("1");
		expect(JSON.parse(p.env.OPENCODE_CONFIG_CONTENT as string)).toEqual({
			$schema: "https://opencode.ai/config.json",
			experimental: { continue_loop_on_deny: true },
			share: "disabled",
			mcp: { "user-srv": { enabled: false }, "repo srv": { enabled: false } },
		});
	});

	it("OpenCode check on 2.4.1, which has no plugin switch, throws isolation-unavailable", () => {
		let thrown: unknown;
		try {
			isolated("opencode", opencodeProbeIsolation, { agentVersion: "2.4.1" });
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toEqual(
			new AgentHostError(
				"isolation-unavailable",
				"OpenCode 2.4.1 has no switch for its plugins",
			),
		);
		expect((thrown as AgentHostError).code).toBe("isolation-unavailable");
	});

	it("Claude Code clean: user settings unread, hooks and plugins off, strict MCP", () => {
		const p = isolated("claude-code", claudeCleanIsolation);
		expect(p.sessionMeta).toEqual({
			claudeCode: {
				options: {
					settingSources: ["project", "local"],
					disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
					perTaskStopAffordance: false,
					mcpServersDelivery: "argv",
					settingsDelivery: "argv",
					askWhenAutoModeCannotCheck: false,
					strictMcpConfig: true,
					settings: { disableAllHooks: true, enabledPlugins: {} },
				},
			},
		});
	});

	it("Claude Code clean turns off each plugin the project's or local settings enable", () => {
		const p = isolated("claude-code", claudeCleanIsolation, {
			isolationHost: host({
				"/w/.claude/settings.json": '{"enabledPlugins":{"mk@mkt":true,"off@mkt":false}}',
				"/w/.claude/settings.local.json": '{"enabledPlugins":{"loc@mkt":true}}',
			}),
		});
		expect(options(p).settings).toEqual({
			disableAllHooks: true,
			enabledPlugins: { "mk@mkt": false, "off@mkt": false, "loc@mkt": false },
		});
	});

	const signInSettings = (text: string) =>
		host({ [join("/c", "settings.json").replaceAll("\\", "/")]: text });

	it.each([
		'{"apiKeyHelper":"get-key"}',
		'{"awsCredentialExport":"x"}',
		'{"env":{"ANTHROPIC_AUTH_TOKEN":"x"}}',
		'{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}',
	])("Claude Code clean is unavailable when the user's settings carry sign-in: %s", (text) => {
		expect(() =>
			isolated("claude-code", claudeCleanIsolation, {
				hostEnv: { ...HOST, CLAUDE_CONFIG_DIR: "/c" },
				isolationHost: signInSettings(text),
			}),
		).toThrow("Your Claude settings carry sign-in");
	});

	it("Claude Code clean holds when the user's settings carry hooks but no sign-in", () => {
		const hooksOnly = isolated("claude-code", claudeCleanIsolation, {
			hostEnv: { ...HOST, CLAUDE_CONFIG_DIR: "/c" },
			isolationHost: signInSettings('{"hooks":{}}'),
		});
		expect(options(hooksOnly).settingSources).toEqual(["project", "local"]);
	});

	const homes = {
		CLAUDE_CONFIG_DIR: "/c",
		CODEX_HOME: "/x",
		GEMINI_CLI_HOME: "/g",
		XDG_DATA_HOME: "/d",
		HOME: "/home/u",
	};
	it.each([
		["claude-code", claudeCleanIsolation, ["ENABLE_CLAUDEAI_MCP_SERVERS"]],

	] as const)(
		"%s clean changes only its listed env keys, keeps the config and data folders and adds no sign-in key",
		(agent, use, listed) => {
			const base = {
				agent,
				level: undefined,
				launch: { command: agent },
				agentVersion: "1.20.0",
				hostEnv: { ...HOST, ...homes },
				isolationHost: host(),
			};
			const own = plan(base);
			const p = plan({ ...base, isolation: [{ use, mcp: ["srv"] }] });
			const changed = Object.keys({ ...own.env, ...p.env }).filter(
				(k) => own.env[k] !== p.env[k],
			);
			expect(changed.sort()).toEqual([...listed]);
			expect(
				Object.fromEntries(Object.keys(homes).map((k) => [k, p.env[k]])),
			).toEqual(homes);
		},
	);
});

describe("planLaunch for OpenCode 2.x, which holds the level through its config", () => {
	const ACTION = "experimental.tool.auto";
	const statement = (action: string, resource: string, effect: string) => ({
		action,
		resource,
		effect,
	});
	const ours = (gateway?: string) => [
		statement(ACTION, "*", "deny"),
		statement(ACTION, "question:*", "allow"),
		statement(ACTION, "todowrite:*", "allow"),
		statement(ACTION, "subagent:*", "allow"),
		statement(ACTION, "skill:*", "allow"),
		...(gateway ? [statement(ACTION, `${gateway}_*`, "allow")] : []),
		statement("experimental.permission.save", "*", "deny"),
	];
	const LEVELS = ["supervised", "auto-edits", "auto"] as const;
	const WATCHER = ["OPENCODE_DISABLE_FILEWATCHER", "OPENCODE_FILEWATCHER_DISABLE"] as const;

	const temp = () => {
		const dir = mkdtempSync(join(tmpdir(), "ah-oc2-"));
		dirs.push(dir);
		return dir;
	};
	const oc = (version: string | null, over: Partial<PlanLaunchInput> = {}) => {
		const runDir = temp();
		const planned = plan({
			agent: "opencode",
			level: "supervised",
			launch: { command: "opencode" },
			runDir,
			agentVersion: version,
			permissionServer: { port: 41234, password: "pw-1" },
			...over,
		});
		return { planned, level: join(runDir, "config", "opencode-level.json") };
	};
	const written = (p: { planned: { files: Record<string, string> }; level: string }) =>
		JSON.parse(p.planned.files[p.level] ?? "null") as Record<string, unknown>;

	it.each(["1.9990.0", null, "not-a-version"])(
		"keeps the 1.x route for version %s: its server, session rules and password, and no level file or start check",
		(version) => {
			const { planned, level } = oc(version);
			expect(planned.args).toEqual(["acp", "--hostname", "127.0.0.1", "--port", "41234"]);
			expect(planned.sessionRules?.rules).toEqual(opencodeSessionRules("supervised", {}));
			expect(planned.env.OPENCODE_SERVER_PASSWORD).toBe("pw-1");
			expect(planned.refusalEndsTurn).toBeUndefined();
			expect(planned.startCheck).toBeUndefined();
			expect(planned.files[level]).toBeUndefined();
			expect(planned.env.OPENCODE_CONFIG).toBeUndefined();
		},
	);

	it.each(["2.0.0-beta.1", "2.6.7"])(
		"on %s passes no server args, sets no session rules or server password, and marks that a refusal ends the turn",
		(version) => {
			const { planned } = oc(version);
			expect(planned.args).toEqual(["acp"]);
			expect(planned.sessionRules).toBeUndefined();
			expect(planned.env.OPENCODE_SERVER_PASSWORD).toBeUndefined();
			expect(planned.refusalEndsTurn).toBe(true);
		},
	);

	it.each(LEVELS)(
		"at %s writes the level file, points OPENCODE_CONFIG at it and asks for the start check",
		(access) => {
			const p = oc("2.6.7", { level: access });
			expect(p.planned.env.OPENCODE_CONFIG).toBe(p.level);
			expect(written(p).policies).toEqual(ours());
			expect(p.planned.startCheck).toStrictEqual({
				args: ["serve", "--stdio", "--port", "0"],
				file: p.level,
				policies: ours(),
				action: ACTION,
			});
		},
	);

	it("allows the gateway's tools by its name with other characters as _", () => {
		const p = oc("2.6.7", {
			gateway: { url: "http://127.0.0.1:1/mcp", token: "t", name: "prisma.lens a-b_9" },
		});
		expect(written(p).policies).toEqual(ours("prisma_lens_a-b_9"));
		expect(p.planned.startCheck?.policies).toEqual(ours("prisma_lens_a-b_9"));
	});

	it.each(LEVELS)("at %s turns the file watcher off over the person's own values", (access) => {
		const { planned } = oc("2.6.7", {
			level: access,
			stored: { OPENCODE_DISABLE_FILEWATCHER: "0", OPENCODE_FILEWATCHER_DISABLE: "false" },
		});
		expect(WATCHER.map((k) => planned.env[k])).toEqual(["1", "1"]);
	});

	const PERSON = `// my OpenCode settings
{
	/* a model */
	"model": "a/b",
	"provider": { "x": { "options": { "baseURL": "https://example.com/v1", "apiKey": "{file:keys/x}" } } },
	"instructions": ["before {file:./a.md} after", "{file:~/notes.md}", "{file:ABSOLUTE}"],
	"plugin": ["./p.js", "../q.js", "some-package"],
	"plugins": ["./r.js"],
	"policies": [{ "action": "experimental.tool.auto", "resource": "read:*", "effect": "deny" },],
}
`;
	const personFile = () => {
		const dir = join(temp(), "own");
		mkdirSync(dir);
		const file = join(dir, "mine.jsonc");
		const absolute = join(dir, "abs.txt").replaceAll("\\", "/");
		writeFileSync(file, PERSON.replace("ABSOLUTE", absolute));
		return { dir, file, absolute };
	};

	it("copies the person's OPENCODE_CONFIG, comments and trailing commas and all, its policies first, its relative references absolute", () => {
		const { dir, file, absolute } = personFile();
		const at = (path: string) => resolve(dir, path).replaceAll("\\", "/");
		const p = oc("2.6.7", { stored: { OPENCODE_CONFIG: file } });
		expect(p.planned.env.OPENCODE_CONFIG).toBe(p.level);
		expect(written(p)).toEqual({
			model: "a/b",
			provider: {
				x: { options: { baseURL: "https://example.com/v1", apiKey: `{file:${at("keys/x")}}` } },
			},
			instructions: [
				`before {file:${at("a.md")}} after`,
				"{file:~/notes.md}",
				`{file:${absolute}}`,
			],
			plugin: [at("p.js"), at("../q.js"), "some-package"],
			plugins: [at("r.js")],
			policies: [statement(ACTION, "read:*", "deny"), ...ours()],
		});
		expect(p.planned.startCheck?.policies).toEqual(ours());
	});

	it.each([
		["does not exist", (file: string) => rmSync(file, { force: true })],
		["cannot be read", (file: string) => { rmSync(file); mkdirSync(file); }],
		["holds an array", (file: string) => writeFileSync(file, "[]")],
		["holds a string", (file: string) => writeFileSync(file, '"x"')],
		["is not JSON", (file: string) => writeFileSync(file, "{ model: x")],
	])("refuses with bad-config-env, naming the file, when the person's OPENCODE_CONFIG %s", (_case, spoil) => {
		const { file } = personFile();
		spoil(file);
		expect(() => oc("2.6.7", { stored: { OPENCODE_CONFIG: file } })).toThrow(
			expect.objectContaining({ code: "bad-config-env", message: expect.stringContaining(file) }),
		);
	});

	it("at Full access writes no level file, leaves the person's OPENCODE_CONFIG and watcher values alone, and allows everything inline", () => {
		const { file } = personFile();
		const p = oc("2.6.7", {
			level: "full-access",
			stored: { OPENCODE_CONFIG: file, OPENCODE_DISABLE_FILEWATCHER: "0" },
		});
		expect(p.planned.files[p.level]).toBeUndefined();
		expect(p.planned.env.OPENCODE_CONFIG).toBe(file);
		expect(p.planned.env.OPENCODE_DISABLE_FILEWATCHER).toBe("0");
		expect(p.planned.env.OPENCODE_FILEWATCHER_DISABLE).toBeUndefined();
		expect(p.planned.startCheck).toBeUndefined();
		expect(p.planned.args).toEqual(["acp"]);
		expect(p.planned.sessionRules).toBeUndefined();
		expect(JSON.parse(p.planned.env.OPENCODE_CONFIG_CONTENT as string).permissions).toEqual([
			{ action: "*", resource: "*", effect: "allow" },
		]);
	});
});

describe("the user's launch arguments", () => {
	const userArgs = ["--add-dir", "/a b", "--verbose", "--model=x"];

	it("go on the agent's own command line, ahead of its ACP arguments", () => {
		const p = plan({ agent: "opencode", launch: { command: "opencode", userArgs: ["--log-level", "DEBUG"] } });
		expect(p.args).toEqual(["--log-level", "DEBUG", "acp"]);
	});

	it("reach Claude Code as the flags its adapter passes on", () => {
		const p = plan({ launch: { command: "claude-agent-acp", userArgs } });
		expect(p.args).toEqual([]);
		expect(p.sessionMeta).toMatchObject({
			claudeCode: { options: { extraArgs: { "add-dir": "/a b", verbose: null, model: "x" } } },
		});
	});

	it.each([
		{ args: ["-c", "x"], said: "Write -c as --name or --name value." },
		{ args: ["--add-dir", "a", "b"], said: "Write b as --name or --name value." },
		{ args: ["--add-dir", "a", "--add-dir", "b"], said: "--add-dir can be given once." },
	])("refuses $args for Claude Code, whose adapter takes one value a flag", ({ args, said }) => {
		expect(AGENT_REGISTRY["claude-code"].refuseLaunchArgs?.(args)).toBe(said);
	});

	it("start Codex's own program ahead of what its adapter asks for, each exactly as written", () => {
		const root = mkdtempSync(join(tmpdir(), "launch args José "));
		dirs.push(root);
		const windows = process.platform === "win32";
		const echo = join(root, "echo.cjs");
		writeFileSync(echo, "console.log(JSON.stringify(process.argv.slice(2)))");
		const codex = join(root, windows ? "codex.cmd" : "codex");
		writeFileSync(
			codex,
			windows
				? `@"${process.execPath}" "%~dp0echo.cjs" %*\r\n`
				: `#!/bin/sh\nexec "${process.execPath}" "${echo}" "$@"\n`,
			{ mode: 0o755 },
		);
		const mine = ["-c", 'model="a b"', "%PATH%", "a&b|c", "it's $HOME", "back\\", "^(x)!", "名前 é"];
		const p = plan({
			agent: "codex",
			runDir: join(root, "run"),
			launch: { command: "codex-acp", companionPath: codex, userArgs: mine },
		});
		writeLaunchFiles(p);
		const program = p.env.CODEX_PATH as string;
		expect(program).not.toBe(codex);
		const said = windows
			? spawnSync(`"${program}" app-server`, { shell: true, encoding: "utf8", env: { ...process.env, ...p.env } })
			: spawnSync(program, ["app-server"], { encoding: "utf8" });
		expect(JSON.parse(said.stdout)).toEqual([...mine, "app-server"]);
	});

	it.each(["a\nb", "a\r\nb"])("refuses %j for Codex, as a line break would end its command", (arg) => {
		expect(AGENT_REGISTRY.codex.refuseLaunchArgs?.(["-c", arg])).toBe(
			"An argument can't hold a line break.",
		);
	});

	it("are refused for a Codex that has no program of its own here", () => {
		expect(() =>
			plan({ agent: "codex", launch: { command: "codex-acp", userArgs: ["--search"] } }),
		).toThrow(expect.objectContaining({ code: "launch-args-need-program" }));
	});
});
