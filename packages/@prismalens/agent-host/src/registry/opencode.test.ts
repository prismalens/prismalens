// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { opencodeSessionRules } from "./opencode.js";

const rule = (permission: string, action: string, pattern = "*") => ({ permission, pattern, action });
const RESTRICTED = ["bash", "edit", "webfetch", "websearch", "codesearch", "external_directory", "doom_loop"];
const ALWAYS = ["question", "read", "glob", "grep", "lsp", "todowrite", "task", "skill"];
const watched = [
	rule("*", "deny"),
	...RESTRICTED.map((p) => rule(p, "deny")),
	rule("*", "ask"),
	...RESTRICTED.map((p) => rule(p, "ask")),
	...ALWAYS.map((p) => rule(p, "allow")),
	rule("read", "ask", "*.env"),
	rule("read", "ask", "*.env.*"),
	rule("read", "allow", "*.env.example"),
];

describe("opencodeSessionRules", () => {
	it.each(["supervised", "auto"] as const)("at %s denies first, then asks for everything but reads", (level) => {
		expect(opencodeSessionRules(level, {})).toEqual(watched);
	});

	it("at auto-edits also allows edits", () => {
		expect(opencodeSessionRules("auto-edits", {})).toEqual([...watched, rule("edit", "allow")]);
	});

	it("at full-access allows everything, outside folders included", () => {
		expect(opencodeSessionRules("full-access", {})).toEqual([rule("*", "allow"), rule("external_directory", "allow")]);
	});

	it("lets the run's own gateway tools run unasked, under the name OpenCode gives the server", () => {
		expect(opencodeSessionRules("supervised", { gateway: "prismalens.run 1" }).at(-1)).toEqual(
			rule("prismalens_run_1_*", "allow"),
		);
	});
});
