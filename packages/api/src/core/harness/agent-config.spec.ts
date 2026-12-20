// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endpointNote, modelConfigPaths } from "./agent-config.js";

describe("agent config the model list depends on", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pl-agent-config-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("resolves each agent's model config files from its config folder or XDG_CONFIG_HOME", () => {
		expect(modelConfigPaths("claude-code", dir, {})).toEqual([join(dir, "settings.json")]);
		expect(modelConfigPaths("codex", undefined, { CODEX_HOME: dir })).toEqual([join(dir, "config.toml")]);
		expect(modelConfigPaths("opencode", undefined, { XDG_CONFIG_HOME: dir })).toEqual([
			join(dir, "opencode", "config.json"),
			join(dir, "opencode", "opencode.json"),
			join(dir, "opencode", "opencode.jsonc"),
		]);
	});

	it("notes a non-Anthropic ANTHROPIC_BASE_URL from settings.json over the spawn env", async () => {
		const note =
			"Claude Code’s ANTHROPIC_BASE_URL points at another endpoint than Anthropic’s, so these bundled models may not be served there.";
		expect(await endpointNote("claude-code", dir, { ANTHROPIC_BASE_URL: "http://localhost:11434" })).toBe(note);
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } }),
		);
		expect(await endpointNote("claude-code", dir, { ANTHROPIC_BASE_URL: "http://localhost:11434" })).toBeNull();
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://localhost:11434/" } }));
		expect(await endpointNote("claude-code", dir, {})).toBe(note);
		writeFileSync(join(dir, "settings.json"), "{ not json");
		expect(await endpointNote("claude-code", dir, {})).toBeNull();
		expect(
			await endpointNote("claude-code", dir, {
				ANTHROPIC_BASE_URL: "http://localhost:11434",
			}),
		).toBe(note);
	});
});
