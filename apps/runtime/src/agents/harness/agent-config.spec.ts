// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { modelConfigPaths } from "./agent-config.js";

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
});
