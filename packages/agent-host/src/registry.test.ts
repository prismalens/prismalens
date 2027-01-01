// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ACCESS_LEVELS,
	type AgentDescriptor,
	AGENT_IDS,
	AGENT_REGISTRY,
	AGENT_ROWS,
	factMismatches,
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
				auto: ["auto", null, "acp-mode"],
				"full-access": ["bypassPermissions", "acceptEdits", "acp-mode"],
			},
			codex: {
				supervised: ["read-only", null, "acp-config"],
				"auto-edits": ["workspace-write", "read-only", "acp-config"],
				auto: ["agent", null, "acp-config"],
				"full-access": ["agent-full-access", null, "acp-config"],
			},
			cursor: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
			antigravity: {
				supervised: ["default", null, "acp-mode"],
				"auto-edits": ["default", null, "acp-mode"],
				auto: ["auto", null, "acp-mode"],
				"full-access": ["default", null, "acp-mode"],
			},
			copilot: {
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
			local: {
				supervised: [null, null, "none"],
				"auto-edits": [null, null, "none"],
				auto: [null, null, "none"],
				"full-access": [null, null, "none"],
			},
		});
	});

	it("name the agent's own reviewer at Auto, or none, for every agent", () => {
		expect(Object.fromEntries(AGENT_IDS.map((id) => [id, AGENT_REGISTRY[id].autoReviewer]))).toEqual({
			opencode: null,
			"claude-code": { mode: "auto" },
			codex: { mode: "agent" },
			cursor: null,
			antigravity: { mode: "auto" },
			copilot: null,
			grok: null,
			local: null,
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
					mcpServersDelivery: "argv",
					settingsDelivery: "argv",
					askWhenAutoModeCannotCheck: false,
				},
			},
		});
		expect(
			AGENT_REGISTRY["claude-code"].sessionMeta?.({ subagentsOnStop: "finish" }),
		).toMatchObject({ claudeCode: { options: { perTaskStopAffordance: true } } });
		expect(AGENT_REGISTRY["claude-code"].facts?.serversOverStdin?.value).toEqual({ since: "2.1.326" });
		expect(
			AGENT_REGISTRY["claude-code"].serversOverStdinMeta,
		).toEqual({ claudeCode: { options: { mcpServersDelivery: "initialize" } } });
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

	it("ships no built-in agent that needs MCP run-file delivery", () => {
		expect(AGENT_IDS.filter((id) => AGENT_REGISTRY[id].gatewayDelivery === "mcp-config-file")).toEqual([]);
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
		expect(rows).toEqual([
			"opencode",
			"claude-code",
			"codex",
			"cursor",
			"antigravity",
			"copilot",
			"grok",
		]);
		const seen = rows.map((id) => {
			const f = AGENT_REGISTRY[id].facts;
			const probed = [f?.loadSession, f?.images, f?.embeddedContext, f?.directories];
			return [id, probed.map((x) => [x?.via, x?.verifiedAt])];
		});
		expect(seen).toEqual(rows.map((id) => [id, [0, 1, 2, 3].map(() => ["probe", undefined])]));
	});

	it("read probed facts from initialize as the engine does, and name each one an answer contradicts", () => {
		const facts = AGENT_REGISTRY.copilot.facts;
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
		const codex = { ...init, agentCapabilities: { ...init.agentCapabilities, sessionCapabilities: { resume: {}, additionalDirectories: {} } } };
		expect(factMismatches(AGENT_REGISTRY.codex.facts, codex)).toEqual(["midTurn: registry has it, agent offers no steering"]);
		expect(factMismatches(AGENT_REGISTRY.codex.facts, { ...codex, _meta: { steering: { supported: true } } })).toEqual([]);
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
			"cursor",
			"antigravity",
			"copilot",
			"grok",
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
	it("declares instance homes only for Claude Code and Codex config and OpenCode data", () => {
		const homes = Object.fromEntries(
			Object.entries(AGENT_REGISTRY)
				.filter(([, row]) => row.instanceHome !== undefined)
				.map(([id, row]) => [id, row.instanceHome]),
		);
		expect(homes).toEqual({ "claude-code": "configDir", codex: "configDir", opencode: "dataDir" });
	});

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

describe("loginEnvKeys", () => {
	it("lists every row's config folder and history env vars among that row's own", () => {
		const missing = AGENT_ROWS.flatMap((row) => {
			const d: AgentDescriptor & { loginEnvKeys?: readonly string[] } = row;
			const moves = new Set([...(d.configDir ? [d.configDir.envKey] : []), ...(d.history?.env ?? [])]);
			return [...moves].filter((name) => !d.loginEnvKeys?.includes(name)).map((name) => `${d.id} ${name}`);
		});
		expect(missing).toEqual([]);
	});
});
