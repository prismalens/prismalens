// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";
import type { AgentId, LaunchPlan } from "@prismalens/agent-host";
import { describe, expect, it } from "vitest";
import { memoryFs } from "./__fixtures__/memory-fs.js";
import { leaveOutside } from "./leave-out.js";

const home = resolve("/home/user");
const repo = resolve(home, "src", "app");
const runDir = resolve("/tmp/run");
const ADDRESS = "http://localhost:6474/mcp";
const URL = "http://127.0.0.1:6474/mcp";

const fs = memoryFs({
	[resolve(home, ".claude.json")]: JSON.stringify({ mcpServers: { mine: { url: URL } } }),
	[resolve(home, ".codex", "config.toml")]: `[mcp_servers.mine]\nurl = "${URL}"\n`,
	[resolve(home, ".config", "opencode", "opencode.json")]: JSON.stringify({ mcp: { mine: { type: "remote", url: URL } } }),
});

const planFor = (agent: AgentId): LaunchPlan => ({
	agent,
	command: agent,
	args: [],
	cwd: repo,
	env: { HOME: home, USERPROFILE: home },
	envState: {},
	level: null,
	sessionMeta: { claudeCode: { options: { disallowedTools: ["X"] } } },
	runEnv: {} as LaunchPlan["runEnv"],
	files: {},
});

const left = (plan: LaunchPlan, over: { addresses?: string[]; ours?: string[] }) =>
	leaveOutside(plan, { agent: plan.agent, cwd: repo, runDir, ...over }, fs);

describe("leaveOutside", () => {
	it.each([
		["no addresses", "claude-code", undefined],
		["empty addresses", "claude-code", []],
		["no matching entry", "claude-code", ["http://localhost:6475/mcp"]],
		["an agent without the feature", "opencode", [ADDRESS]],
	] as const)("gives back the same plan for %s", (_name, agent, addresses) => {
		const plan = planFor(agent);
		expect(left(plan, addresses ? { addresses: [...addresses] } : {})).toBe(plan);
	});

	it("denies Claude Code's matching entry in a new plan, leaving the one given as it was", () => {
		const plan = planFor("claude-code");
		const before = structuredClone(plan);
		expect(left(plan, { addresses: [ADDRESS] })).toEqual({
			...before,
			sessionMeta: {
				claudeCode: { options: { disallowedTools: ["X"], settings: { deniedMcpServers: [{ serverUrl: URL }] } } },
			},
		});
		expect(plan).toEqual(before);
	});

	it("turns Codex's matching entry off in a new plan, leaving the one given as it was", () => {
		const plan = planFor("codex");
		const before = structuredClone(plan);
		const got = left(plan, { addresses: [ADDRESS] });
		expect(JSON.parse(got.env.CODEX_CONFIG ?? "null")).toEqual({ mcp_servers: { mine: { url: URL, enabled: false } } });
		expect(plan).toEqual(before);
	});

	it("keeps a server PrismaLens hands the session on, turning Codex's config filtering off", () => {
		const got = left(planFor("codex"), { addresses: [ADDRESS], ours: ["mine"] });
		expect(got.env.DISABLE_MCP_CONFIG_FILTERING).toBe("true");
		expect(JSON.parse(got.env.CODEX_CONFIG ?? "{}").mcp_servers?.mine).toBeUndefined();
	});
});
