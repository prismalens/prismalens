// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { isolateLaunch } from "../launch.js";
import { claudeLeaveOut, codexLeaveOut, type Isolation, type OutsideEntry } from "./isolation.js";

const URL_A = "http://localhost:6474/mcp";
const URL_B = "http://127.0.0.1:6474/mcp?from=me";
const entry = (name: string, url: string, shared = false): OutsideEntry => ({ name, url, shared });

function applied(use: Isolation, o: { env?: Record<string, string>; sessionMeta?: Record<string, unknown>; ours?: string[] } = {}) {
	return isolateLaunch(
		{ env: o.env ?? {}, args: [], files: {}, ...(o.sessionMeta ? { sessionMeta: o.sessionMeta } : {}) },
		[{ use, mcp: [] }],
		{ runDir: "run", ours: o.ours ?? [] },
	);
}

describe("claudeLeaveOut", () => {
	it("denies each address once, as written, a shared name's too, beside the session meta already there", () => {
		const plan = applied(
			claudeLeaveOut([entry("a", URL_A), entry("b", URL_B, true), entry("c", URL_A)]),
			{ sessionMeta: { claudeCode: { options: { disallowedTools: ["X"], settings: { disableAllHooks: true } } } } },
		);
		expect(plan.sessionMeta).toEqual({
			claudeCode: {
				options: {
					disallowedTools: ["X"],
					settings: { disableAllHooks: true, deniedMcpServers: [{ serverUrl: URL_A }, { serverUrl: URL_B }] },
				},
			},
		});
	});
});

describe("codexLeaveOut", () => {
	const config = (plan: { env: Record<string, string> }) => JSON.parse(plan.env.CODEX_CONFIG as string);

	it("turns each entry off by name with its address, merged into what CODEX_CONFIG already holds", () => {
		const held = { model: "m", mcp_servers: { theirs: { enabled: false } } };
		const plan = applied(codexLeaveOut([entry("a", URL_A), entry("docs.v2", URL_B)]), {
			env: { CODEX_CONFIG: JSON.stringify(held) },
		});
		expect(config(plan)).toEqual({
			model: "m",
			mcp_servers: {
				theirs: { enabled: false },
				a: { url: URL_A, enabled: false },
				"docs.v2": { url: URL_B, enabled: false },
			},
		});
		expect(plan.env.DISABLE_MCP_CONFIG_FILTERING).toBeUndefined();
	});

	it("leaves a shared name on", () => {
		const plan = applied(codexLeaveOut([entry("a", URL_A), entry("both", URL_B, true)]));
		expect(config(plan)).toEqual({ mcp_servers: { a: { url: URL_A, enabled: false } } });
		expect(plan.env.DISABLE_MCP_CONFIG_FILTERING).toBeUndefined();
	});

	it("does not list a name PrismaLens's own server has, and turns Codex's config filtering off instead", () => {
		const plan = applied(codexLeaveOut([entry("a", URL_A), entry("prismalens", URL_B)]), { ours: ["prismalens"] });
		expect(config(plan)).toEqual({ mcp_servers: { a: { url: URL_A, enabled: false } } });
		expect(plan.env.DISABLE_MCP_CONFIG_FILTERING).toBe("true");
	});
});
