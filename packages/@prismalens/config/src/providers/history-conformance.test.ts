// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * #1239 (e) 6: an agent provider lists `projects.import` exactly when its agent-host row (joined
 * by `launch`, as HARNESS_REGISTRY joins them) has a `history` reader.
 */
import { AGENT_ROWS } from "@prismalens/agent-host/registry";
import { agents } from "@prismalens/providers/agents";
import { describe, expect, it } from "vitest";
import { historyEnvKeys, historyRows } from "../harness";

interface ProviderLike {
	launch: string;
	entryPoints?: readonly string[];
}
interface RowLike {
	id: string;
	history?: unknown;
}

function mismatches(providers: readonly ProviderLike[], rows: readonly RowLike[]): string[] {
	const byId = new Map(rows.map((r) => [r.id, r]));
	const out: string[] = [];
	for (const p of providers) {
		const lists = (p.entryPoints ?? []).includes("projects.import");
		const reads = byId.get(p.launch)?.history !== undefined;
		if (lists && !reads) out.push(`${p.launch}: lists projects.import, row has no history`);
		if (!lists && reads) out.push(`${p.launch}: row has history, provider does not list projects.import`);
	}
	return out;
}

const providers = agents() as readonly ProviderLike[];
const rows = AGENT_ROWS as readonly RowLike[];

describe("projects.import conformance (#1239 (e) 6)", () => {
	it("finds no provider whose projects.import listing disagrees with its agent-host row's history", () => {
		expect(mismatches(providers, rows)).toEqual([]);
	});

	it("lists projects.import on exactly the seven agents with a reader", () => {
		expect(
			providers.filter((p) => p.entryPoints?.includes("projects.import")).map((p) => p.launch).sort(),
		).toEqual(["antigravity", "claude-code", "codex", "copilot", "gemini", "goose", "opencode"]);
	});

	it("fails when the Gemini row's history is removed", () => {
		const broken = rows.map((r) => (r.id === "gemini" ? { id: r.id } : r));
		expect(mismatches(providers, broken)).toEqual([
			"gemini: lists projects.import, row has no history",
		]);
	});

	it("fails when the Gemini provider drops projects.import while its row keeps history", () => {
		const broken = providers.map((p) =>
			p.launch === "gemini"
				? { ...p, entryPoints: (p.entryPoints ?? []).filter((e) => e !== "projects.import") }
				: p,
		);
		expect(mismatches(broken, rows)).toEqual([
			"gemini: row has history, provider does not list projects.import",
		]);
	});
});

describe("config's history re-exports (#1239 (e))", () => {
	it("historyRows names the seven agents that list projects.import, and historyEnvKeys their nine root env vars", () => {
		expect([
			historyRows().map((r) => r.id).sort(),
			historyEnvKeys().sort(),
		]).toEqual([
			["antigravity", "claude-code", "codex", "copilot", "gemini", "goose", "opencode"],
			["APPDATA", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "GEMINI_CLI_HOME", "GEMINI_HOME", "GOOSE_PATH_ROOT", "OPENCODE_DB", "XDG_DATA_HOME"],
		]);
	});
});
