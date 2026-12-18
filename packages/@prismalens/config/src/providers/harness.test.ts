// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	refuseModel,
	isSafeGatewayUrl,
	HARNESS_REGISTRY,
	modeFidelity,
	runsInSandbox,
	resolveHarnessModel,
	resumeBlockedReason,
	ACCESS_LEVELS,
	type AccessLevel,
	levelOfAgentMode,
	mergeConfigPatch,
	preferredModel,
} from "./harness.js";

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("provider keys", () => {
	it("lists real provider keys for every multi-provider harness row, never a bare wildcard", () => {
		for (const [id, descriptor] of Object.entries(HARNESS_REGISTRY)) {
			for (const key of descriptor.providerKeys ?? []) {
				expect(key.endsWith("*"), `${id} providerKeys must not use a wildcard`).toBe(
					false,
				);
			}
		}
	});
});

describe("harness config (#817: the repo's own agent config loads)", () => {
	const runEnv = {
		configDir: "/c",
		dataDir: "/d",
		cwd: "/w",
	};

	it("opencode loads the snapshot's own config and keeps looping after a refusal", () => {
		const row = HARNESS_REGISTRY.opencode;
		expect(row.acpEnv(runEnv)).toEqual({});
		expect(row.configEnv).toEqual({ file: "opencode.json", key: "OPENCODE_CONFIG_CONTENT" });
		const config = JSON.parse(row.configFiles?.(runEnv)["opencode.json"] ?? "{}");
		expect(config.permission).toBeUndefined();
		expect(config.share).toBe("disabled");
		expect(config.experimental).toEqual({ continue_loop_on_deny: true });
	});

	it("opencode keeps the user's own config home and OPENCODE_CONFIG_DIR, so their model, providers and agents apply (#791, #817)", () => {
		expect(HARNESS_REGISTRY.opencode.acpEnv({ cwd: "/r", configDir: "/c", dataDir: "/d" })).toEqual({});
	});

	it("claude-code takes the operator's model over ACP, never from an env it writes (R4.2)", () => {
		const env = HARNESS_REGISTRY["claude-code"].acpEnv(runEnv);
		for (const key of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) {
			expect(env[key]).toBeUndefined();
		}
	});

	it("codex's mode comes from the run's mode, not its base env (#673 w21)", () => {
		expect(HARNESS_REGISTRY.codex.acpEnv(runEnv).INITIAL_AGENT_MODE).toBeUndefined();
	});


	it("claude-code, codex and copilot keep the user's own config and sign-in", () => {
		const keys = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "HOME"];
		const written = Object.fromEntries(
			(["claude-code", "codex", "copilot"] as const).map((id) => {
				const env = HARNESS_REGISTRY[id].acpEnv(runEnv);
				return [id, Object.fromEntries(Object.entries(env).filter(([key]) => keys.includes(key)))];
			}),
		);
		expect(written).toEqual({ "claude-code": {}, codex: {}, copilot: {} });
	});

	it("claude-code drives the PATH claude, never a second bundled binary (#650)", () => {
		expect(
			HARNESS_REGISTRY["claude-code"].acpEnv({
				...runEnv,
				companionPath: "/usr/local/bin/claude",
			}).CLAUDE_CODE_EXECUTABLE,
		).toBe("/usr/local/bin/claude");
		expect(
			HARNESS_REGISTRY["claude-code"].acpEnv(runEnv).CLAUDE_CODE_EXECUTABLE,
		).toBeUndefined();
	});

	it("claude-code loads the user's, the repo's and the local settings, and has no plan-mode tools (#673 w7-4, #817)", () => {
		// cea3a5938: a stopped turn's background sub-agents stop too unless the user picked "finish".
		expect(HARNESS_REGISTRY["claude-code"].sessionMeta?.()).toEqual({
			claudeCode: {
				options: {
					settingSources: ["user", "project", "local"],
					disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
					perTaskStopAffordance: false,
				},
			},
		});
		expect(
			HARNESS_REGISTRY["claude-code"].sessionMeta?.({ subagentsOnStop: "finish" }),
		).toMatchObject({ claudeCode: { options: { perTaskStopAffordance: true } } });
	});
});

describe("row data every reader needs (#634)", () => {
	it("gives every row a non-empty loginHint", () => {
		for (const [id, descriptor] of Object.entries(HARNESS_REGISTRY)) {
			expect(descriptor.loginHint.length, `${id} loginHint`).toBeGreaterThan(0);
		}
	});

	it("gives every row a modelVia matching how it actually takes a model", () => {
		expect(Object.fromEntries(Object.entries(HARNESS_REGISTRY).map(([id, row]) => [id, row.modelVia]))).toEqual({
			opencode: "acp",
			"claude-code": "acp",
			codex: "acp",
			cursor: "acp",
			antigravity: "acp",
			copilot: "unsupported",
			grok: "acp",
			local: "acp",
		});
	});
});

describe("gateway URL (claude-code)", () => {
	it("passes https and loopback http, refuses http to another host", () => {
		for (const ok of ["https://gw.example.com", "http://127.0.0.1:11434", "http://localhost:4000"]) {
			expect(isSafeGatewayUrl(ok), ok).toBe(true);
		}
		expect(isSafeGatewayUrl("http://gw.lan:4000")).toBe(false);
		expect(isSafeGatewayUrl("http://127.0.0.1.evil.example/v1")).toBe(false);
	});
});

describe("resolveHarnessModel (#337 run e, G11)", () => {
	it("takes the host env's model when the operator set none, and the operator's over it (walk f18)", () => {
		const env = { ANTHROPIC_MODEL: "gemma4:31b-cloud" };
		expect(resolveHarnessModel("claude-code", undefined, env)).toEqual({
			model: "gemma4:31b-cloud",
			source: "env",
		});
		expect(resolveHarnessModel("claude-code", "claude-sonnet-5", env)).toEqual({
			model: "claude-sonnet-5",
			source: "operator",
		});
		expect(resolveHarnessModel("claude-code", undefined, {})).toEqual({
			source: "harness-default",
		});
	});


	it("takes the operator's model first, with its source", () => {
		expect(resolveHarnessModel("opencode", " zen/free ")).toEqual({ model: "zen/free", source: "operator" });
	});

	it("ships no product default for OpenCode, so OpenCode picks its own model", () => {
		expect(HARNESS_REGISTRY.opencode.defaultModel).toBeUndefined();
		expect(resolveHarnessModel("opencode")).toEqual({ source: "harness-default" });
		expect(HARNESS_REGISTRY.opencode.configFiles?.({ cwd: "/r", configDir: "/c", dataDir: "/d" })["opencode.json"]).not.toContain(
			'"model"',
		);
	});

	it("names the harness default as the source when a row has none", () => {
		expect(resolveHarnessModel("copilot", "")).toEqual({ source: "harness-default" });
	});
});

describe("refuseModel (#639 rec 4)", () => {
	it("refuses a model on a harness that cannot take one, and nothing else", () => {
		expect(refuseModel("copilot", "synthetic/model-a")).toBe(
			"GitHub Copilot picks its own model. Unstar synthetic/model-a in the picker above.",
		);
		expect(refuseModel("copilot", undefined)).toBeNull();
		expect(refuseModel("copilot", "  ")).toBeNull();
		expect(refuseModel("codex", "synthetic/model-a")).toBeNull();
		expect(refuseModel("opencode", "synthetic/model-a")).toBeNull();
	});
});

describe("resumeBlockedReason (#747)", () => {
	it("is null on a row that passed the resume probe and names the harness otherwise", () => {
		expect(resumeBlockedReason("claude-code")).toBeNull();
		expect(resumeBlockedReason("copilot")).toBeNull();
		expect(resumeBlockedReason("local")).toBe(
			"Local agent can't reopen a finished session, so a new run starts from the report.",
		);
	});
});

describe("sandbox and fidelity (#673 w51)", () => {
	it("runs only Codex's sandboxed modes in its sandbox, never full access", () => {
		for (const mode of ["read-only", "workspace-write", "agent"]) expect(runsInSandbox("codex", mode)).toBe(true);
		expect(runsInSandbox("codex", "agent-full-access")).toBe(false);
		expect(runsInSandbox("claude-code", "plan")).toBe(false);
		expect(runsInSandbox("opencode", null)).toBe(false);
	});

	it("calls a mode enforced only when its sandbox check says so (#673 w51)", () => {
		expect(modeFidelity({ state: "enforced", reason: "refused" })).toBe("enforced");
		expect(modeFidelity({ state: "unknown", reason: "timed out" })).toBe("cooperative");
		expect(modeFidelity({ state: "none", reason: "no sandbox" })).toBe("cooperative");
		expect(modeFidelity(undefined)).toBe("cooperative");
	});
});

describe("permission levels (#673 w21 ruling 2026-10-10)", () => {
	it("gives every row access for all four levels with non-empty mechanism and non-empty line(null)", () => {
		for (const [id, descriptor] of Object.entries(HARNESS_REGISTRY)) {
			for (const level of ACCESS_LEVELS) {
				const access = descriptor.access[level];
				expect(access, `${id} missing access for ${level}`).toBeDefined();
				expect(access.mechanism.length, `${id} ${level} mechanism`).toBeGreaterThan(0);
				const line = access.line(null);
				expect(typeof line).toBe("string");
				expect(line.length, `${id} ${level} line(null)`).toBeGreaterThan(0);
			}
		}
	});

	it("never uses a plan mode as an access level mode", () => {
		const planIds = new Set(["plan"]);
		for (const [id, descriptor] of Object.entries(HARNESS_REGISTRY)) {
			for (const level of ACCESS_LEVELS) {
				const mode = descriptor.access[level].mode;
				if (mode) {
					expect(planIds.has(mode), `${id} ${level} must not use plan mode ${mode}`).toBe(false);
				}
			}
		}
	});

	it("configures harness-specific access level modes and mechanisms", () => {
		expect(HARNESS_REGISTRY["claude-code"].access["full-access"].fallbackMode).toBe("acceptEdits");
		expect(HARNESS_REGISTRY["claude-code"].access.auto.fallbackMode).toBe("acceptEdits");
		expect(HARNESS_REGISTRY.codex.access["auto-edits"].mode).toBe("workspace-write");
		expect(HARNESS_REGISTRY.codex.access["auto-edits"].fallbackMode).toBe("read-only");
		expect(HARNESS_REGISTRY.codex.modeMechanism).toBe("acp");

	});

	it("levelOfAgentMode round-trips every non-null mode and returns null for unknown ids", () => {
		for (const [id, descriptor] of Object.entries(HARNESS_REGISTRY)) {
			const harnessId = id as keyof typeof HARNESS_REGISTRY;
			const seenModes = new Set<string>();
			for (const level of ACCESS_LEVELS) {
				const mode = descriptor.access[level].mode;
				if (mode && !seenModes.has(mode)) {
					seenModes.add(mode);
					expect(levelOfAgentMode(harnessId, mode), `${harnessId} mode ${mode}`).toBe(level);
				}
			}
			expect(levelOfAgentMode(harnessId, "unknown-mode-id")).toBeNull();
			expect(levelOfAgentMode(harnessId, null)).toBeNull();
		}
	});

	describe("OpenCode levels keep the user's own rules (#809)", () => {
		type Json = Record<string, unknown>;
		// OpenCode 1.18.30: the global file merges first (remeda mergeDeep keeps its key order), then
		// the agent's rules = its top-level rules then agent.<name>.permission; the last match wins.
		function effective(user: Json, level: AccessLevel, agent: string, tool: string, input: string): unknown {
			const generated = JSON.parse(
				HARNESS_REGISTRY.opencode.configFiles?.({ cwd: "/r", configDir: "/c", dataDir: "/d" })["opencode.json"] ?? "{}",
			);
			const ours = mergeConfigPatch(generated, HARNESS_REGISTRY.opencode.access[level].configPatch?.(user) ?? {});
			const merged = mergeConfigPatch(user, ours) as {
				permission?: Json;
				agent?: Record<string, { permission?: Json }>;
			};
			const rules = (map: Json | undefined) =>
				Object.entries(map?.[tool] === undefined ? {} : typeof map[tool] === "string" ? { "*": map[tool] } : (map[tool] as Json));
			const escape = (t: string) => t.replace(/[.+?^$(){}|[\]\\]/g, "\\$&");
			const glob = (p: string) => new RegExp(`^${p.split("*").map(escape).join(".*")}$`);
			const all = [...rules(merged.permission), ...rules(merged.agent?.[agent]?.permission)];
			return all.findLast(([pattern]) => glob(pattern).test(input))?.[1];
		}

		it("a deny pattern in the global config stays at every level, on the run's agent and its subagents", () => {
			const user = { permission: { bash: { "rm -rf *": "deny" } } };
			for (const level of ACCESS_LEVELS) {
				for (const agent of ["build", "general", "explore"]) {
					expect(effective(user, level, agent, "bash", "rm -rf /srv"), `${level} ${agent}`).toBe("deny");
				}
			}
			expect(effective(user, "full-access", "build", "bash", "ls")).toBe("allow");
			expect(effective(user, "supervised", "build", "bash", "ls")).toBe("ask");
		});

		it("the level replaces the user's own allow catch-all, and their patterns stay", () => {
			const user = { permission: { bash: { "*": "allow", "git status*": "allow" }, edit: "allow" } };
			expect(effective(user, "supervised", "build", "bash", "ls")).toBe("ask");
			expect(effective(user, "supervised", "build", "bash", "git status")).toBe("allow");
			expect(effective(user, "supervised", "build", "edit", "a.ts")).toBe("ask");
		});

		it("webfetch and websearch stay single actions, as OpenCode's schema requires", () => {
			for (const level of ACCESS_LEVELS) {
				const patch = HARNESS_REGISTRY.opencode.access[level].configPatch?.({}) as {
					permission: Record<string, unknown>;
					agent: Record<string, { permission: Record<string, unknown> }>;
				};
				for (const map of [patch.permission, ...Object.values(patch.agent).map((a) => a.permission)]) {
					expect(typeof map.webfetch, level).toBe("string");
					expect(typeof map.websearch, level).toBe("string");
				}
			}
		});

		it("a deny catch-all stays, and so do agent rules written without one", () => {
			expect(effective({ permission: { webfetch: "deny" } }, "full-access", "build", "webfetch", "https://x")).toBe("deny");
			const user = { agent: { build: { permission: { bash: { "rm *": "deny" } } } } };
			expect(effective(user, "full-access", "build", "bash", "rm x")).toBe("deny");
			expect(effective(user, "full-access", "build", "bash", "ls")).toBe("allow");
			const custom = { agent: { triage: { permission: { bash: { "kubectl delete*": "deny" } } } } };
			expect(effective(custom, "auto", "triage", "bash", "kubectl delete pod x")).toBe("deny");
		});
	});

	it("contains no inspiration names", () => {
		const forbidden = /t3code|t3 code|\bT3('s)?\b|traycer|pingdotgg/i;
		for (const [id, descriptor] of Object.entries(HARNESS_REGISTRY)) {
			expect(descriptor.label).not.toMatch(forbidden);
			for (const level of ACCESS_LEVELS) {
				const line = descriptor.access[level].line(null);
				expect(line).not.toMatch(forbidden);
			}
		}
	});

	it("Given agent-adapters package.json, When checking the adapter pins, Then each exact version equals the registry row's tested version", () => {
		const pkgPath = join(
			dirname(fileURLToPath(import.meta.url)),
			"../../../agent-adapters/package.json",
		);
		const manifest = JSON.parse(readFileSync(pkgPath, "utf8")) as {
			devDependencies?: Record<string, string>;
		};
		// The adapters are bundled at build time, so their pins are devDependencies (#906).
		const deps = Object.entries(manifest.devDependencies ?? {}).filter(([pkg]) =>
			/^@agentclientprotocol\/.+-acp$/.test(pkg),
		);
		expect(deps.length).toBeGreaterThan(0);
		for (const [pkg, version] of deps) {
			const row = Object.values(HARNESS_REGISTRY).find(
				(r) => r.adapterPackage === pkg,
			);
			expect(row, `missing registry row for adapter package ${pkg}`).toBeDefined();
			expect(version).toBe(row?.tested?.version);
		}
	});

	it("HARNESS_REGISTRY claude-code has the systemPromptVia fact claude-meta and no other row has it (#817)", () => {
		expect(HARNESS_REGISTRY["claude-code"].facts?.systemPromptVia?.value).toBe("claude-meta");
		const others = Object.entries(HARNESS_REGISTRY)
			.filter(([id]) => id !== "claude-code")
			.map(([id, row]) => [id, row.facts?.systemPromptVia]);
		expect(others).toEqual(others.map(([id]) => [id, undefined]));
	});
});



describe("reservedEnvNames (#907)", () => {
	it("names what PrismaLens sets on the child, the config-dir key and the custom-model key", async () => {
		const { reservedEnvNames } = await import("./harness.js");
		expect(reservedEnvNames("claude-code").sort()).toEqual(
			[
				"ANTHROPIC_CUSTOM_MODEL_OPTION",
				"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
				"CLAUDE_CODE_EXECUTABLE",
				"CLAUDE_CONFIG_DIR",
			].sort(),
		);
		expect(reservedEnvNames("codex")).toEqual(
			expect.arrayContaining(["DEFAULT_AUTH_REQUEST", "CODEX_PATH", "CODEX_HOME"]),
		);
		expect(reservedEnvNames("local")).toEqual([]);
	});
});

// One tile, one agent (#1101): an ACP entry that is a harness's own takes that harness's letters.
describe("agent tiles", () => {
	it("no two agents share a tile's letters across the harnesses and the ACP registry", async () => {
		const { ACP_MARKS } = await import("../acp-marks.js");
		const owner = new Map<string, string>();
		for (const [id, h] of Object.entries(HARNESS_REGISTRY))
			for (const acp of h.acpRegistryIds ?? []) owner.set(acp, id);
		const tiles = new Map<string, Set<string>>();
		const add = (letters: string, agent: string) =>
			tiles.set(letters, (tiles.get(letters) ?? new Set()).add(agent));
		for (const [id, h] of Object.entries(HARNESS_REGISTRY))
			if (h.mark) add(h.mark.letters, id);
		for (const [id, m] of Object.entries(ACP_MARKS))
			if ("letters" in m && !(owner.has(id) && !HARNESS_REGISTRY[owner.get(id) as keyof typeof HARNESS_REGISTRY]?.mark))
				add(m.letters, owner.get(id) ?? id);
		const shared = [...tiles].filter(([, a]) => a.size > 1).map(([l, a]) => `${l}: ${[...a].join(", ")}`);
		expect(shared).toEqual([]);
	});
});

describe("preferredModel", () => {
	it("declares preferModelSuffix -free on opencode and swaps OpenCode's own paid default for the first -free entry", () => {
		expect(HARNESS_REGISTRY.opencode.preferModelSuffix).toBe("-free");
		expect(
			preferredModel(
				"opencode",
				{ servedModel: "opencode/big-pickle" },
				[{ id: "opencode/big-pickle" }, { id: "opencode/alpha-free" }, { id: "opencode/beta-free" }],
			),
		).toBe("opencode/alpha-free");
	});

	it("keeps a model from a provider the person signed OpenCode into", () => {
		expect(
			preferredModel(
				"opencode",
				{ servedModel: "anthropic/claude-sonnet-4" },
				[{ id: "anthropic/claude-sonnet-4" }, { id: "opencode/alpha-free" }],
			),
		).toBe("anthropic/claude-sonnet-4");
	});

	it("falls back to the first current known -free model when entries is empty, skipping legacy ones", () => {
		expect(
			preferredModel(
				"opencode",
				null,
				[],
				[
					{ id: "opencode/old-free", status: "legacy" },
					{ id: "opencode/paid", status: "current" },
					{ id: "opencode/fresh-free", status: "current" },
					{ id: "opencode/second-free", status: "current" },
				],
			),
		).toBe("opencode/fresh-free");
	});

	it("keeps the agent's own served model when it already ends with -free", () => {
		expect(
			preferredModel(
				"opencode",
				{ servedModel: "opencode/mine-free" },
				[{ id: "opencode/other-free" }],
			),
		).toBe("opencode/mine-free");
	});

	it("leaves agents without preferModelSuffix unchanged", () => {
		expect(HARNESS_REGISTRY["claude-code"].preferModelSuffix).toBeUndefined();
		expect(
			preferredModel(
				"claude-code",
				{ servedModel: "claude-sonnet-4" },
				[{ id: "claude-sonnet-4" }, { id: "claude-something-free" }],
			),
		).toBe("claude-sonnet-4");
	});
});
