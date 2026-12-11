// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ACCESS_LEVELS,
	AGENT_IDS,
	AGENT_REGISTRY,
	AGENT_ROWS,
	factMismatches,
	GATEWAY_RUN_FILE,
	isSafeGatewayUrl,
	levelOfAgentMode,
	MODE_NAMES,
	modeName,
	reopens,
	reservedEnvNames,
	resolveLevel,
	rewindViaOf,
	staleFacts,
	USER_SETUPS,
} from "./registry/index.js";

describe("levels", () => {
	it("are exactly the four ids app.prisma stores", () => {
		expect(ACCESS_LEVELS).toEqual(["supervised", "auto-edits", "auto", "full-access"]);
	});

	it("map every agent and level to its mode, fallback and mechanism", () => {
		const table = Object.fromEntries(
			AGENT_IDS.map((agent) => [
				agent,
				Object.fromEntries(
					ACCESS_LEVELS.map((level) => {
						const r = resolveLevel(agent, level);
						return [level, [r.mode?.id ?? null, r.fallback?.id ?? null, r.mechanism]];
					}),
				),
			]),
		);
		expect(table).toEqual({
			opencode: {
				supervised: ["build", null, "opencode-permission"],
				"auto-edits": ["build", null, "opencode-permission"],
				auto: ["build", null, "opencode-permission"],
				"full-access": ["build", null, "opencode-permission"],
			},
			"claude-code": {
				supervised: ["default", null, "acp-mode"],
				"auto-edits": ["acceptEdits", null, "acp-mode"],
				auto: ["auto", "acceptEdits", "acp-mode"],
				"full-access": ["bypassPermissions", "acceptEdits", "acp-mode"],
			},
			codex: {
				supervised: ["read-only", null, "acp-config"],
				"auto-edits": ["workspace-write", "read-only", "acp-config"],
				auto: ["agent", null, "acp-config"],
				"full-access": ["agent-full-access", null, "acp-config"],
			},
			gemini: {
				supervised: ["default", null, "acp-mode"],
				"auto-edits": ["autoEdit", null, "acp-mode"],
				auto: ["default", null, "acp-mode"],
				"full-access": ["yolo", null, "acp-mode"],
			},
			cursor: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
			antigravity: {
				supervised: ["default", null, "acp-mode"],
				"auto-edits": ["auto_edit", null, "acp-mode"],
				auto: ["default", null, "acp-mode"],
				"full-access": ["yolo", null, "acp-mode"],
			},
			copilot: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
			kiro: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
			grok: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
			qwen: {
				supervised: ["default", null, "acp-mode"],
				"auto-edits": ["auto-edit", null, "acp-mode"],
				auto: ["auto", null, "acp-mode"],
				"full-access": ["yolo", null, "acp-mode"],
			},
			goose: {
				supervised: ["approve", null, "acp-mode"],
				"auto-edits": ["approve", null, "acp-mode"],
				auto: ["smart_approve", null, "acp-mode"],
				"full-access": ["auto", null, "acp-mode"],
			},
			deepagents: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
			local: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
		});
	});

	it("name every mode a level uses by the agent's own name", () => {
		for (const agent of AGENT_IDS)
			for (const level of ACCESS_LEVELS) {
				const r = resolveLevel(agent, level);
				for (const m of [r.mode, r.fallback])
					if (m) expect(m.name).toBe(MODE_NAMES[agent][m.id]);
			}
		expect(resolveLevel("claude-code", "supervised").mode?.name).toBe("Manual");
		expect(resolveLevel("codex", "auto").mode?.name).toBe("Auto review");
	});

	it("prefer the name a probe offered", () => {
		expect(modeName("codex", "agent", [{ id: "agent", name: "Agent" }])).toBe("Agent");
		expect(levelOfAgentMode("claude-code", "acceptEdits")).toBe("auto-edits");
		expect(levelOfAgentMode("codex", "nope")).toBeNull();
	});

	it("give the opencode overlay the user's deny rules back", () => {
		const patch = resolveLevel("opencode", "full-access").configPatch?.({
			permission: { bash: { "rm *": "deny" } },
		});
		expect(patch).toMatchObject({
			permission: { bash: { "*": "allow" } },
			agent: { build: { permission: { bash: { "*": "allow", "rm *": "deny" } } } },
		});
	});
});

describe("agent rows", () => {
	it("list every file under registry/agents, in AGENT_IDS order, each keyed by its own id", () => {
		const files = readdirSync(join(import.meta.dirname, "registry/agents"))
			.map((f) => f.replace(/[.]ts$/, ""))
			.sort();
		expect(AGENT_ROWS.map((r) => r.id).sort()).toEqual(files);
		expect(AGENT_ROWS.map((r) => r.id)).toEqual([...AGENT_IDS]);
		expect(Object.entries(AGENT_REGISTRY).map(([k, r]) => k === r.id)).toEqual(AGENT_IDS.map(() => true));
	});
});

describe("registry facts", () => {
	it("keep today's rulings: Claude loads user, project and local settings, no plan-mode tools", () => {
		// cea3a5938: a stopped turn's background sub-agents stop too unless the user picked "finish".
		expect(AGENT_REGISTRY["claude-code"].sessionMeta?.()).toEqual({
			claudeCode: {
				options: {
					settingSources: ["user", "project", "local"],
					disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
					perTaskStopAffordance: false,
				},
			},
		});
		expect(
			AGENT_REGISTRY["claude-code"].sessionMeta?.({ subagentsOnStop: "finish" }),
		).toMatchObject({ claudeCode: { options: { perTaskStopAffordance: true } } });
		const opencodeArgs = AGENT_REGISTRY.opencode.acpArgs({ configDir: "c", dataDir: "d", cwd: "w" });
		expect(opencodeArgs).toEqual(["acp"]);
		expect(opencodeArgs).not.toContain("--pure");
	});

	it("appends the brief to Claude's system prompt, and only Claude's, from its source-read fact (#817)", () => {
		expect(AGENT_REGISTRY["claude-code"].facts?.systemPromptVia).toMatchObject({
			value: "claude-meta",
			via: "source",
		});
		for (const id of AGENT_IDS.filter((a) => a !== "claude-code"))
			expect(AGENT_REGISTRY[id].facts?.systemPromptVia, id).toBeUndefined();
	});

	it("starts Gemini with --acp alone and forces no folder trust (#848)", () => {
		const env = { configDir: "c", dataDir: "d", cwd: "w" };
		expect(AGENT_REGISTRY.gemini.acpArgs(env)).toEqual(["--acp"]);
		expect(AGENT_REGISTRY.gemini.acpEnv(env)).toEqual({});
	});

	it("hands deepagents the gateway by --mcp-config once launch marks the run file, and nothing without one (#848)", () => {
		const row = AGENT_REGISTRY.deepagents;
		const env = { configDir: "/run/config", dataDir: "d", cwd: "w" };
		expect(row.gatewayDelivery).toBe("mcp-config-file");
		expect(row.acpArgs(env)).toEqual(["--acp"]);
		expect(row.configFiles?.(env)).toEqual({});
		const gateway = { url: "http://127.0.0.1:9/mcp", token: "tok", name: "prismalens-x" };
		expect(row.acpArgs({ ...env, gateway, runFile: true })).toEqual([
			"--acp",
			"--mcp-config",
			`/run/config/${GATEWAY_RUN_FILE}`,
		]);
		expect(row.acpArgs({ ...env, configDir: "C:\\run\\config", gateway, runFile: true }).at(-1)).toBe(
			`C:\\run\\config\\${GATEWAY_RUN_FILE}`,
		);
		expect(AGENT_IDS.filter((a) => AGENT_REGISTRY[a].gatewayDelivery)).toEqual(["deepagents"]);
	});

	it("keeps userSetup a setting with more than one value", () => {
		expect(USER_SETUPS.length).toBeGreaterThan(1);
		expect(USER_SETUPS).toContain("inherit");
	});

	it("lists the env names the host sets itself", () => {
		expect(reservedEnvNames("codex").sort()).toEqual(["CODEX_HOME", "CODEX_PATH", "DEFAULT_AUTH_REQUEST"]);
	});

	it("allows plain http only on loopback", () => {
		expect(isSafeGatewayUrl("https://gw.example")).toBe(true);
		expect(isSafeGatewayUrl("http://127.0.0.1:4000")).toBe(true);
		expect(isSafeGatewayUrl("http://[::1]:4000")).toBe(true);
		expect(isSafeGatewayUrl("http://gw.example")).toBe(false);
	});

	it("imports no Node built-in, with or without node:, so the registry is safe for the browser", () => {
		const dir = join(import.meta.dirname, "registry");
		const files = readdirSync(dir, { recursive: true })
			.map(String)
			.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
		expect(files).toContain(join("agents", "opencode.ts"));
		// Static, side-effect, dynamic and require forms; a comment naming `node:` is not one.
		const nodeImport = new RegExp(
			String.raw`(?:from|import|require)\s*\(?\s*["'](?:node:|(?:${builtinModules.join("|")})["'])`,
		);
		const builtins = [
			'import { readFileSync } from "fs";',
			"import { readFile } from 'fs/promises';",
			'import "fs";',
			'await import("fs");',
			'require("fs");',
			'import { join } from "node:path";',
		];
		expect(builtins.filter((line) => nodeImport.test(line))).toEqual(builtins);
		const others = ['from "fs-extra";', 'from "./path";', 'from "@scope/events";'];
		expect(others.filter((line) => nodeImport.test(line))).toEqual([]);
		expect(files.filter((f) => nodeImport.test(readFileSync(join(dir, f), "utf8")))).toEqual([]);
	});
});

describe("agent facts (#1101)", () => {
	it("give every probed row its four probed facts, with no version stamp: the probe asserts them live", () => {
		const rows = AGENT_IDS.filter((id) => AGENT_REGISTRY[id].facts);
		// deepagents gained its facts in 395d70363.
		expect(rows).toEqual([
			"opencode",
			"claude-code",
			"codex",
			"gemini",
			"cursor",
			"antigravity",
			"copilot",
			"kiro",
			"grok",
			"qwen",
			"goose",
			"deepagents",
		]);
		const seen = rows.map((id) => {
			const f = AGENT_REGISTRY[id].facts;
			const probed = [f?.loadSession, f?.images, f?.embeddedContext, f?.directories];
			return [id, probed.map((x) => [x?.via, x?.verifiedAt])];
		});
		expect(seen).toEqual(rows.map((id) => [id, [0, 1, 2, 3].map(() => ["probe", undefined])]));
	});

	it("read probed facts from initialize as the engine does, and name each one an answer contradicts", () => {
		const facts = AGENT_REGISTRY.gemini.facts;
		const init = {
			agentCapabilities: {
				promptCapabilities: { image: true, embeddedContext: true },
				sessionCapabilities: { resume: {} },
			},
		};
		expect(factMismatches(facts, init)).toEqual([]);
		expect(
			factMismatches(facts, {
				agentCapabilities: {
					loadSession: false,
					promptCapabilities: { image: false, embeddedContext: true },
					sessionCapabilities: { additionalDirectories: {} },
				},
			}),
		).toEqual([
			"loadSession: registry true, agent false",
			"images: registry true, agent false",
			"directories: registry false, agent true",
		]);
		expect(factMismatches(AGENT_REGISTRY.local.facts, init)).toEqual([]);
	});

	it("name each source-read fact read on other versions, and never a probed one", () => {
		const read = { cli: "1.0.0", adapter: "0.1.0" };
		const probe = { value: true, via: "probe" } as const;
		const facts = {
			loadSession: probe,
			images: probe,
			embeddedContext: probe,
			directories: probe,
			systemPromptVia: { value: "claude-meta", via: "source", verifiedAt: read },
			regroupsLinks: { value: true, via: "source", verifiedAt: { cli: "1.1.0", adapter: null } },
		} as const;
		expect(staleFacts(facts, { cli: "9.9.9", adapter: read.adapter })).toEqual([
			"systemPromptVia (source, checked on cli 1.0.0, adapter 0.1.0)",
			"regroupsLinks (source, checked on cli 1.1.0)",
		]);
		expect(staleFacts(facts, read)).toEqual(["regroupsLinks (source, checked on cli 1.1.0)"]);
		expect(staleFacts(facts, { cli: read.cli, adapter: "9.9.9" })).toEqual([
			"systemPromptVia (source, checked on cli 1.0.0, adapter 0.1.0)",
			"regroupsLinks (source, checked on cli 1.1.0)",
		]);
	});

	it("reopen a finished run only where session load is a fact", () => {
		expect(AGENT_IDS.filter((id) => reopens(AGENT_REGISTRY[id]))).toEqual([
			"opencode",
			"claude-code",
			"codex",
			"gemini",
			"cursor",
			"antigravity",
			"copilot",
			"grok",
			"qwen",
			"goose",
			"deepagents",
		]);
	});
});

describe("rewind facts (#1193)", () => {
	const probe = { value: false, via: "probe" } as const;
	const forkFacts = {
		loadSession: probe,
		images: probe,
		embeddedContext: probe,
		directories: probe,
		rewindVia: {
			value: "fork-at-message",
			via: "source",
			verifiedAt: { cli: "1.0.0", adapter: "0.1.0" },
		},
	} as const;

	it("fork at the message only on the exact adapter version the fact was read on; every other case replays", () => {
		const claude = AGENT_REGISTRY["claude-code"].facts;
		const pin = claude?.rewindVia?.verifiedAt.adapter ?? "";
		expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
		expect(
			[pin, `${pin}.1`, `0.${pin}`, "", null, undefined].map((v) => rewindViaOf(claude, v)),
		).toEqual(["fork-at-message", "replay", "replay", "replay", "replay", "replay"]);
	});

	it("replay for an agent whose fact is replay, one with no rewind fact, and one with no facts, whatever version it reports", () => {
		expect(rewindViaOf(AGENT_REGISTRY.codex.facts, "2.6.0")).toBe("replay");
		const { rewindVia: _, ...noFact } = forkFacts;
		expect(rewindViaOf(noFact, "0.1.0")).toBe("replay");
		expect(rewindViaOf(undefined, "0.1.0")).toBe("replay");
	});

	it("name a fork-at-message agent whose initialize offers no session/fork as a mismatch, and not one that offers it", () => {
		expect(factMismatches(forkFacts, { agentCapabilities: {} })).toEqual([
			"rewindVia: registry fork-at-message, agent offers no session/fork",
		]);
		expect(factMismatches(forkFacts, { agentCapabilities: { sessionCapabilities: { fork: null } } })).toEqual([
			"rewindVia: registry fork-at-message, agent offers no session/fork",
		]);
		expect(factMismatches(forkFacts, { agentCapabilities: { sessionCapabilities: { fork: {} } } })).toEqual([]);
	});

	it("never ask a replay agent to offer session/fork", () => {
		const replay = { ...forkFacts, rewindVia: { ...forkFacts.rewindVia, value: "replay" } } as const;
		expect(factMismatches(replay, { agentCapabilities: {} })).toEqual([]);
	});
});

describe("isolated instance credentials (#1398)", () => {
	it("Claude Code declares its inherited endpoint, clears API and OAuth overrides, and keeps Anthropic config under the instance home", () => {
		const credentials = AGENT_REGISTRY["claude-code"].instanceCredentials;
		expect(credentials?.unset).toContain("ANTHROPIC_API_KEY");
		expect.soft(credentials?.endpoint).toBe("ANTHROPIC_BASE_URL");
		expect.soft(credentials?.unset).not.toContain("ANTHROPIC_BASE_URL");
		expect(credentials?.unset).toContain("CLAUDE_CODE_OAUTH_TOKEN");
		expect(credentials?.dirs).toEqual({ ANTHROPIC_CONFIG_DIR: "anthropic" });
	});

	it("Codex declares its inherited endpoint, clears API and auth request overrides, and declares no additional config directory", () => {
		const credentials = AGENT_REGISTRY.codex.instanceCredentials;
		expect(credentials?.unset).toContain("OPENAI_API_KEY");
		expect(credentials?.unset).toContain("CODEX_API_KEY");
		expect(credentials?.unset).toContain("CODEX_ACCESS_TOKEN");
		expect.soft(credentials?.endpoint).toBe("OPENAI_BASE_URL");
		expect.soft(credentials?.unset).not.toContain("OPENAI_BASE_URL");
		expect(credentials?.unset).toContain("DEFAULT_AUTH_REQUEST");
		expect(credentials?.dirs).toBeUndefined();
	});
});
